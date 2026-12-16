import { EventEmitter } from 'node:events';

import {
  Address,
  Devices,
  findDeviceById,
  MINIHOST_TYPE,
  SarpDatagram,
  SarpQueryType,
} from '@nibus/core';
import type { DeviceId, INibusConnection } from '@nibus/core';
import type * as Core from '@nibus/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Finder from './Finder';

vi.mock('@nibus/core', async importOriginal => ({
  ...(await importOriginal<typeof Core>()),
  findDeviceById: vi.fn(),
}));

const charon = { address: new Address('::1:01'), type: 0xc101, version: 0x0202 };
const minihost = { address: new Address('::2:02'), type: MINIHOST_TYPE, version: 0x0206 };
const usbOwner = { ...minihost, address: new Address('::3:03') };
type Device = typeof charon;

let devices: Devices;

const versionInfo = ({ address: source, type, version }: Device) => ({ source, type, version });
const foundDevice = ({ address, type, version }: Device, owner: DeviceId) => ({
  owner,
  address: address.toString(),
  type,
  version,
});

function connectionFor(category: 'charon' | 'minihost', gateway: Device) {
  const connection = Object.assign(new EventEmitter(), {
    description: category === 'charon' ? { category, mib: 'charon' } : { category },
    isClosed: false,
    getVersion: vi.fn((address: Address) => {
      const device = address.equals(Address.empty) ? gateway : minihost;
      return Promise.resolve(versionInfo(device));
    }),
    sendDatagram: vi.fn<(request: SarpDatagram) => Promise<void>>().mockResolvedValue(undefined),
  });
  const owner = devices.create(
    gateway.address,
    gateway.type,
    gateway.version,
    connection as unknown as INibusConnection,
  );
  return { connection, owner };
}

function sarpReply(queryType: SarpQueryType, device: Device): SarpDatagram {
  const queryParam = Buffer.alloc(5);
  queryParam.writeUInt16BE(device.type, 3);
  return new SarpDatagram({
    destination: Address.empty,
    source: device.address,
    isResponse: true,
    queryType,
    queryParam,
    mac: Buffer.from(device.address.raw),
  });
}

function collectFound() {
  const finder = new Finder();
  const found = vi.fn();
  finder.on('found', found);
  return { finder, found };
}

describe('Finder on Charon', () => {
  beforeEach(() => {
    devices = new Devices();
    vi.mocked(findDeviceById).mockImplementation(id => devices.findById(id));
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(findDeviceById).mockReset();
  });

  it.each([
    {
      title: 'keeps both routes to a downstream Minihost',
      usbGateway: usbOwner,
      foundViaUsb: true,
    },
    {
      title: 'does not rediscover a Minihost on the USB port it owns',
      usbGateway: minihost,
      foundViaUsb: false,
    },
  ])('$title while ignoring duplicates on each route', async ({ usbGateway, foundViaUsb }) => {
    const bridge = connectionFor('charon', charon);
    const usb = connectionFor('minihost', usbGateway);
    for (const { connection } of [bridge, usb]) {
      connection.sendDatagram.mockImplementationOnce(({ queryType }) => {
        connection.emit('sarp', sarpReply(queryType, minihost));
        connection.emit('sarp', sarpReply(queryType, minihost));
        return Promise.resolve();
      });
    }
    bridge.connection.sendDatagram.mockImplementationOnce(({ queryType }) => {
      bridge.connection.emit('sarp', sarpReply(queryType, charon));
      bridge.connection.emit('sarp', sarpReply(queryType, minihost));
      return Promise.resolve();
    });

    const { finder, found } = collectFound();
    const run = finder.run({ owners: [bridge.owner.id, usb.owner.id] });
    await vi.runAllTimersAsync();
    await run;

    expect(found).toHaveBeenCalledTimes(foundViaUsb ? 3 : 2);
    expect(found).toHaveBeenCalledWith(foundDevice(charon, bridge.owner.id));
    expect(found).toHaveBeenCalledWith(foundDevice(minihost, bridge.owner.id));
    if (foundViaUsb) expect(found).toHaveBeenCalledWith(foundDevice(minihost, usb.owner.id));
    else expect(found).not.toHaveBeenCalledWith(foundDevice(minihost, usb.owner.id));
    expect(bridge.connection.getVersion.mock.calls).toEqual([[Address.empty], [minihost.address]]);
    expect(usb.connection.getVersion.mock.calls).toEqual(foundViaUsb ? [[minihost.address]] : []);
  });

  it('filters both the Charon owner and SARP replies by the requested type', async () => {
    const { connection, owner } = connectionFor('charon', charon);
    connection.sendDatagram.mockImplementationOnce(request => {
      expect(request.queryType).toBe(SarpQueryType.ByType);
      expect(request.queryParam.readUInt16BE(3)).toBe(minihost.type);
      connection.emit('sarp', sarpReply(request.queryType, { ...minihost, type: charon.type }));
      connection.emit('sarp', sarpReply(SarpQueryType.All, minihost));
      connection.emit('sarp', sarpReply(request.queryType, minihost));
      return Promise.resolve();
    });

    const { finder, found } = collectFound();
    const run = finder.run({ owners: [owner.id], type: minihost.type });
    await vi.runAllTimersAsync();
    await run;

    expect(found).toHaveBeenCalledExactlyOnceWith(foundDevice(minihost, owner.id));
    expect(connection.getVersion.mock.calls).toEqual([[Address.empty], [minihost.address]]);
  });

  it('searches a group downstream without probing or returning the Charon owner', async () => {
    const { connection, owner } = connectionFor('charon', charon);
    connection.sendDatagram.mockImplementationOnce(({ queryType }) => {
      expect(queryType).toBe(SarpQueryType.ByGroup);
      connection.emit('sarp', sarpReply(queryType, charon));
      connection.emit('sarp', sarpReply(queryType, minihost));
      return Promise.resolve();
    });

    const { finder, found } = collectFound();
    const run = finder.run({ owners: [owner.id], address: '5.6' });
    await vi.runAllTimersAsync();
    await run;

    expect(found).toHaveBeenCalledExactlyOnceWith(foundDevice(minihost, owner.id));
    expect(connection.getVersion.mock.calls).toEqual([[minihost.address]]);
  });

  it.each([
    { cancel: false, outcome: 'accepts' },
    { cancel: true, outcome: 'suppresses' },
  ])('$outcome a late response to the third poll', async ({ cancel }) => {
    const { connection, owner } = connectionFor('charon', charon);
    const pending = Promise.withResolvers<ReturnType<typeof versionInfo>>();
    connection.getVersion
      .mockResolvedValueOnce(versionInfo(charon))
      .mockReturnValueOnce(pending.promise);

    const { finder, found } = collectFound();
    const run = finder.run({ owners: [owner.id], type: minihost.type });
    await vi.advanceTimersByTimeAsync(8500);
    expect(connection.sendDatagram).toHaveBeenCalledTimes(3);
    connection.emit('sarp', sarpReply(SarpQueryType.ByType, minihost));
    expect(connection.getVersion).toHaveBeenCalledTimes(2);
    const canceled = cancel ? finder.cancel() : undefined;
    pending.resolve(versionInfo(minihost));
    await vi.runAllTimersAsync();
    await Promise.all([run, canceled]);

    if (cancel) expect(found).not.toHaveBeenCalled();
    else expect(found).toHaveBeenCalledExactlyOnceWith(foundDevice(minihost, owner.id));
    expect(connection.listenerCount('sarp')).toBe(0);
  });
});
