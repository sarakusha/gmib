import debugFactory from 'debug';

import type { RunnableEvents } from '/@common/Runnable';
import Runnable from '/@common/Runnable';

import type { DeviceId, IDevice, INibusConnection, SarpDatagram } from '@nibus/core';
import { Address, AddressType, createSarp, findDeviceById, SarpQueryType } from '@nibus/core';

import type { DeviceInfo } from '/@renderer/store/sessionSlice';
import type { FinderOptions } from '/@common/helpers';
import { delay, notEmpty, tuplify } from '/@common/helpers';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:finder`);

interface FinderEvents extends RunnableEvents {
  found: (info: DeviceInfo) => void;
}

type Link = { device: IDevice; connection: INibusConnection };

const isCurrent = ({ device, connection }: Link): boolean =>
  !connection.isClosed && connection.owner === device && device.connection === connection;

const readVersion = async (link: Link, address: Address) => {
  try {
    return await link.connection.getVersion(address);
  } catch (error) {
    debug('Version request for %s on %s failed: %O', address, link.connection.path, error);
    return undefined;
  }
};

const getConnection = (owner: DeviceId): Link | undefined => {
  const device = findDeviceById(owner);
  if (!device) {
    debug(`Unknown device ${owner}`);
    return undefined;
  }
  const { connection, address: ownerAddress } = device;
  if (!connection || connection.isClosed) {
    debug(`Device ${ownerAddress} not connected`);
    return undefined;
  }
  if (connection.owner !== device) {
    debug(`Device ${ownerAddress} does not own the connection`);
    return undefined;
  }
  return { device, connection };
};

const isOwner = (connection: INibusConnection, address: Address): boolean => {
  const { owner } = connection;
  if (!owner) return false;
  if (address.type !== AddressType.net) return address.equals(owner.address);
  const mib: string = Reflect.getMetadata('mib', owner);
  return (
    (mib?.startsWith('minihost') || mib === 'charon') &&
    address.domain === owner.domain &&
    address.subnet === owner.subnet &&
    address.device === owner.did
  );
};

export default class Finder extends Runnable<FinderOptions, FinderEvents> {
  protected async macFinder(address: Address, connections: Link[]): Promise<void> {
    let rest = connections.filter(({ connection }) => !isOwner(connection, address));
    let first = true;
    while (this.isRunning && !this.isCanceled && rest.length > 0) {
      if (first) first = false;
      else await delay(1);
      if (this.isCanceled) return;
      const results = await Promise.all(
        rest.map(async link => {
          if (this.isCanceled || !isCurrent(link)) return undefined;
          return tuplify(await readVersion(link, address), link);
        }),
      );
      rest = [];
      for (const result of results) {
        if (this.isCanceled) return;
        if (!result) continue;
        const [response, link] = result;
        if (!isCurrent(link)) continue;
        if (!response) rest.push(link);
        else
          this.emit('found', {
            address: address.toString(),
            version: response.version,
            type: response.type,
            owner: link.device.id,
          });
      }
    }
  }

  protected async runImpl({ owners, type, address }: FinderOptions): Promise<void> {
    const connections = owners.map(getConnection).filter(notEmpty);
    if (this.isCanceled) return;
    if (!connections.length) throw new Error('Нет доступных подключений NiBUS.');
    const addr = new Address(address);
    let emptyRounds = 0;
    let createRequest: () => SarpDatagram;
    let queryType = SarpQueryType.All;
    if (type) {
      queryType = SarpQueryType.ByType;
      createRequest = () => createSarp(queryType, [0, 0, 0, (type >> 8) & 0xff, type & 0xff]);
    } else {
      switch (addr.type) {
        case AddressType.net:
        case AddressType.mac:
          await this.macFinder(addr, connections);
          return;
        case AddressType.group:
          queryType = SarpQueryType.ByGroup;
          createRequest = () => createSarp(queryType, [...addr.raw.slice(0, 5)].reverse());
          break;
        default:
          queryType = SarpQueryType.All;
          createRequest = () => createSarp(queryType, [0, 0, 0, 0, 0]);
          break;
      }
    }
    const pending: Promise<void>[] = [];
    const listeners = connections.map(link => {
      const { connection, device } = link;
      // The same MAC can be reachable directly on USB and behind Charon.
      const detected = new Set([device.address.toString()]);
      const listener = (datagram: SarpDatagram): void => {
        if (
          this.isCanceled ||
          !isCurrent(link) ||
          datagram.queryType !== queryType ||
          !datagram.isResponse
        )
          return;
        const { deviceType } = datagram;
        if (!deviceType || (queryType === SarpQueryType.ByType && deviceType !== type)) return;
        const mac = new Address(datagram.mac);
        const key = mac.toString();
        if (detected.has(key)) return;
        detected.add(key);
        emptyRounds = 0;
        const read = readVersion(link, mac).then(info => {
          if (this.isCanceled || !isCurrent(link)) return;
          this.emit('found', {
            owner: device.id,
            address: key,
            version: info?.version,
            type: deviceType,
          });
        });
        pending.push(read);
      };
      connection.on('sarp', listener);
      return tuplify(connection, listener);
    });
    try {
      // Charon answers an empty-address version request itself. SARP goes to RS-485.
      if (queryType !== SarpQueryType.ByGroup) {
        await Promise.all(
          connections.map(async link => {
            if (
              this.isCanceled ||
              !isCurrent(link) ||
              link.connection.description.category !== 'charon'
            )
              return;
            const info = await readVersion(link, Address.empty);
            if (!info || this.isCanceled || !isCurrent(link)) return;
            if (!type || info.type === type) {
              this.emit('found', {
                owner: link.device.id,
                address: info.source.toString(),
                version: info.version,
                type: info.type,
              });
            }
          }),
        );
      }
      while (!this.isCanceled && emptyRounds < 3) {
        emptyRounds += 1;
        const sent = await Promise.all(
          connections.map(async link => {
            if (this.isCanceled || !isCurrent(link)) return undefined;
            try {
              await link.connection.sendDatagram(createRequest());
              return true;
            } catch (error) {
              debug(
                'SARP request on %s (%s) failed: %O',
                link.connection.path,
                link.device.id,
                error,
              );
              return false;
            }
          }),
        );
        if (this.isCanceled || sent.every(result => result === undefined)) break;
        if (!sent.includes(true)) throw new Error('Не удалось отправить запрос NiBUS.');
        await delay(3);
      }
    } finally {
      listeners.forEach(([connection, listener]) => connection.off('sarp', listener));
      await Promise.all(pending);
    }
  }
}
