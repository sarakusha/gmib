import debugFactory from 'debug';

import type { RunnableEvents } from '/@common/Runnable';
import Runnable from '/@common/Runnable';

import type { DeviceId, INibusConnection, SarpDatagram } from '@nibus/core';
import { Address, AddressType, createSarp, findDeviceById, SarpQueryType } from '@nibus/core';

import type { DeviceInfo } from '/@renderer/store/sessionSlice';
import type { FinderOptions } from '/@common/helpers';
import { delay, notEmpty, tuplify } from '/@common/helpers';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:finder`);

interface FinderEvents extends RunnableEvents {
  found: (info: DeviceInfo) => void;
}

type Link = { owner: DeviceId; connection: INibusConnection };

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
  return { owner, connection };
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
        rest.map(async link => tuplify(await link.connection.getVersion(address), link)),
      );
      if (this.isCanceled) return;
      results.forEach(
        ([response, { connection, owner }]) =>
          response &&
          !connection.isClosed &&
          connection.owner?.id === owner &&
          this.emit('found', {
            address: address.toString(),
            version: response.version,
            type: response.type,
            owner,
          }),
      );
      rest = results
        .filter(([response, { connection }]) => !response && !connection.isClosed)
        .map(([, connection]) => connection);
    }
  }

  protected async runImpl({ owners, type, address }: FinderOptions): Promise<void> {
    const connections = owners.map(getConnection).filter(notEmpty);
    if (!connections.length) return;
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
    const listeners = connections.map(({ connection, owner }) => {
      // The same MAC can be reachable directly on USB and behind Charon.
      const detected = new Set([connection.owner!.address.toString()]);
      const listener = (datagram: SarpDatagram): void => {
        if (this.isCanceled || datagram.queryType !== queryType || !datagram.isResponse) return;
        const { deviceType } = datagram;
        if (!deviceType || (queryType === SarpQueryType.ByType && deviceType !== type)) return;
        const mac = new Address(datagram.mac);
        const key = mac.toString();
        if (detected.has(key)) return;
        detected.add(key);
        emptyRounds = 0;
        const read = connection
          .getVersion(mac)
          .catch(error => {
            debug('Error reading version for %s: %s', key, error);
            return undefined;
          })
          .then(info => {
            if (this.isCanceled || connection.isClosed || connection.owner?.id !== owner) return;
            this.emit('found', { owner, address: key, version: info?.version, type: deviceType });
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
          connections.map(async ({ connection, owner }) => {
            if (connection.description.category !== 'charon') return;
            const info = await connection.getVersion(Address.empty);
            if (!info || this.isCanceled || connection.isClosed || connection.owner?.id !== owner)
              return;
            if (!type || info.type === type) {
              this.emit('found', {
                owner,
                address: info.source.toString(),
                version: info.version,
                type: info.type,
              });
            }
          }),
        );
      }
      while (!this.isCanceled && emptyRounds < 3) {
        const active = connections.filter(({ connection }) => !connection.isClosed);
        if (!active.length) break;
        emptyRounds += 1;
        await Promise.all(active.map(({ connection }) => connection.sendDatagram(createRequest())));
        await delay(3);
      }
    } finally {
      listeners.forEach(([connection, listener]) => connection.off('sarp', listener));
      await Promise.all(pending);
    }
  }
}
