import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { connect, type Socket } from 'net';
import type * as Net from 'net';
import { Duplex } from 'node:stream';
import { Connection, IO, Packet, RESPONSE, Session } from '@novastar/codec';
import { findUsbDevices, usb, watchUsbDevices } from '@novastar/usb';
import AddressMapping from '@novastar/native/AddressMapping';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Novastar } from '../../common/novastar';
import master from '../src/MasterBrowser';

vi.mock('net', async importOriginal => ({
  ...(await importOriginal<typeof Net>()),
  connect: vi.fn(),
}));
vi.mock('@novastar/net', async importOriginal => ({
  ...(await importOriginal<typeof import('@novastar/net')>()),
  findNetDevices: async () => [],
}));
vi.mock('../src/screen', () => ({ getScreens: async () => [] }));
vi.mock('@novastar/usb', () => ({
  findUsbDevices: vi.fn(() => []),
  watchUsbDevices: vi.fn(),
  usb: { open: vi.fn(), release: vi.fn(async () => {}) },
}));
vi.mock('../src/licenseState', () => ({ hasLicenseCapability: () => false }));
vi.mock('../src/localConfig', () => ({ default: { get: () => 'local' } }));

const topology = readFileSync(new URL('./fixtures/novastar-test.scr', import.meta.url));
const id = '/COM4';
const attach = () => master.createSerialConnection('COM4', 9001, 'localhost');

// NiBUS keeps the bridge open even when the sender is off. Exercise the real
// NovaStar encoder, response decoder and timeout with a sender that has no DVI.
function mockSender(initialPower: boolean, path?: string) {
  let powered = initialPower;
  const requests: number[] = [];
  const writes: number[] = [];
  const socket = new Duplex({
    read() {},
    write(chunk: Buffer, _, done) {
      if (chunk.toString() !== path) {
        const request = new Packet(chunk);
        requests.push(request.address);
        if (request.io !== IO.Read) writes.push(request.address);
        if (powered && request.destination === 0) {
          const reply = new Packet(Packet.baseSize + request.length);
          reply.head = RESPONSE;
          reply.serno = request.serno;
          reply.destination = request.source;
          reply.source = request.destination;
          reply.deviceType = request.deviceType;
          reply.port = request.port;
          reply.rcvIndex = request.rcvIndex;
          reply.io = request.io;
          reply.address = request.address;
          reply.length = request.length;
          reply.data.fill(0);
          if (request.address === Number(AddressMapping.DeviceTypeAddr)) reply.data[0] = 1;
          const offset = request.address - AddressMapping.Sender_SoftwareSpaceAddr;
          if (offset >= 0 && offset < topology.length) topology.copy(reply.data, 0, offset);
          Packet.crc(reply, true);
          queueMicrotask(() => socket.push(Packet.raw(reply)));
        }
      }
      done();
    },
  });
  return {
    socket,
    requests,
    writes,
    power: (on: boolean) => {
      powered = on;
    },
  };
}

async function bridge(initialPower = false, host = 'localhost', path = 'COM4') {
  const sender = mockSender(initialPower, path);
  vi.mocked(connect).mockReturnValueOnce(sender.socket as Socket);
  const ready = master.createSerialConnection(path, 9001, host);
  sender.socket.emit('connect');
  await ready;
  return sender;
}

const add = vi.fn<(device: Novastar) => void>();
const remove = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.clearAllMocks();
  vi.spyOn(master, 'reload').mockResolvedValue(undefined);
  master.on('add', add);
  master.on('remove', remove);
});

afterEach(async () => {
  vi.useRealTimers();
  await master.close();
  master.removeAllListeners();
  vi.restoreAllMocks();
});

it('waits for power, loses it and recovers again without reconnecting the USB bridge', async () => {
  const port = await bridge();
  expect(master['serialPorts'].get(id)?.connection?.isSerial).toBe(true);
  await vi.advanceTimersByTimeAsync(2000);
  expect(add).not.toHaveBeenCalled();
  expect(master.reload).not.toHaveBeenCalled();
  expect(port.requests).toEqual([AddressMapping.IsHasDVISignalAddr]);
  expect(await master.getAll()).toEqual([]);
  port.power(true);
  await vi.advanceTimersByTimeAsync(30000);
  expect(add).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      path: id,
      isSerial: true,
      connected: true,
      hasDVISignalIn: false,
    }),
  );
  expect(master.reload).toHaveBeenCalledExactlyOnceWith(id, true);
  port.power(false);
  await vi.advanceTimersByTimeAsync(31000);
  expect(remove).toHaveBeenCalledExactlyOnceWith(id);
  expect(await master.getAll()).toEqual([]);
  port.power(true);
  await vi.advanceTimersByTimeAsync(30000);
  expect(add).toHaveBeenCalledTimes(2);
  expect(add.mock.calls[1][0].configurationId).not.toBe(add.mock.calls[0][0].configurationId);
  expect(master.reload).toHaveBeenCalledTimes(2);
  expect(connect).toHaveBeenCalledOnce();
  expect(port.requests).toHaveLength(4);
});

it('retries immediately on manual search, even with network discovery disabled', async () => {
  const port = await bridge(true);
  await vi.advanceTimersByTimeAsync(1000);
  port.power(false);
  const snapshot = master.getAll();
  await vi.advanceTimersByTimeAsync(1000);
  expect(await snapshot).toEqual([]);
  expect(remove).toHaveBeenCalledOnce();
  port.power(true);
  await attach();
  await Promise.all([master.discover(), master.discover()]);
  expect(connect).toHaveBeenCalledOnce();
  expect(add).toHaveBeenCalledTimes(2);
  expect(port.requests).toHaveLength(3);
  await master.discover();
  expect(port.requests).toHaveLength(3);
});

it('probes and reads only local USB while the master can still list legacy forwards', async () => {
  const local = await bridge(true);
  const forwarded = await bridge(true, '192.0.2.2');
  await Promise.all([master.discoverSerial(), master.discoverSerial()]);
  expect(local.requests).toHaveLength(1);
  expect(forwarded.requests).toEqual([]);
  await master.discover();
  expect(forwarded.requests).toHaveLength(1);
  expect(await master.getLocalSerials()).toMatchObject([{ path: id, isSerial: true }]);
  expect(forwarded.requests).toHaveLength(1);
  expect(await master.getAll()).toMatchObject([
    { path: id, isSerial: true },
    { path: '192.0.2.2/COM4', isSerial: true },
  ]);
});

it('keeps active and unpowered local bridges when yielding the network master role', async () => {
  vi.spyOn(master, 'openBroadcastDetector').mockImplementation(() => {});
  master.open();
  await master.discover();
  const local = await bridge(true);
  const pending = await bridge(false, 'localhost', '/dev/ttyUSB0');
  const forwarded = await bridge(true, '192.0.2.2');
  await vi.advanceTimersByTimeAsync(2000);
  const configurationId = add.mock.calls[0][0].configurationId;
  const closing = master.closeNetwork();
  await vi.advanceTimersByTimeAsync(1);
  expect(await closing).toBe(true);
  expect(remove).toHaveBeenCalledExactlyOnceWith('192.0.2.2/COM4');
  expect(forwarded.socket.destroyed).toBe(true);
  expect(local.socket.destroyed).toBe(false);
  expect(pending.socket.destroyed).toBe(false);
  pending.power(true);
  await master.discoverSerial();
  expect(await master.getLocalSerials()).toMatchObject([
    { path: id, isSerial: true, configurationId },
    { path: '/dev/ttyUSB0', isSerial: true },
  ]);
  expect(connect).toHaveBeenCalledTimes(3);

  await master.close();
  expect(local.socket.destroyed).toBe(true);
  expect(pending.socket.destroyed).toBe(true);
  expect(await master.getAll()).toEqual([]);
  await vi.advanceTimersByTimeAsync(32000);
  expect(vi.getTimerCount()).toBe(0);
});

it('stops checking a detached bridge and ignores its pending timeout after reattachment', async () => {
  const first = await bridge();
  await vi.advanceTimersByTimeAsync(1000);
  first.socket.destroy();
  await once(first.socket, 'close');
  const second = await bridge(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(add).toHaveBeenCalledOnce();
  expect(remove).not.toHaveBeenCalled();
  second.socket.destroy();
  await once(second.socket, 'close');
  expect(remove).toHaveBeenCalledExactlyOnceWith(id);
  await vi.advanceTimersByTimeAsync(65000);
  expect(first.requests).toHaveLength(1);
  expect(second.requests).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels the initial probe on shutdown', async () => {
  const port = await bridge(true);
  await master.close();
  await vi.advanceTimersByTimeAsync(32000);
  expect(port.socket.destroyed).toBe(true);
  expect(port.requests).toEqual([]);
  expect(add).not.toHaveBeenCalled();
});

it('discovers a native USB controller without NiBUS and keeps it local until detach', async () => {
  const stop = vi.fn();
  vi.mocked(watchUsbDevices).mockReturnValue(stop);
  const device = { path: 'USB@0-1.2', busNumber: 0, deviceAddress: 3 };
  vi.mocked(findUsbDevices).mockReturnValue([device]);
  vi.mocked(master.reload).mockRestore();
  const sender = mockSender(true);
  const session = new Session(new Connection(sender.socket));
  vi.mocked(usb.open).mockResolvedValue(session);
  master.startNativeUsb();
  await vi.advanceTimersByTimeAsync(5000);
  await master.discoverSerial();
  expect(usb.open).toHaveBeenCalledOnce();
  expect(sender.requests).toContain(AddressMapping.Sender_SoftwareSpaceAddr);
  expect(sender.writes).toEqual([]);
  expect(add).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ path: '/' + device.path, isSerial: true, connected: true }),
  );
  expect(connect).not.toHaveBeenCalled();
  await master.closeNetwork();
  expect(session.isConnected).toBe(true);
  vi.mocked(findUsbDevices).mockReturnValue([]);
  vi.mocked(watchUsbDevices).mock.calls[0][0]();
  await vi.advanceTimersByTimeAsync(3000);
  expect(session.isConnected).toBe(false);
  expect(remove).toHaveBeenCalledExactlyOnceWith('/' + device.path);
  await master.close();
  expect(stop).toHaveBeenCalledOnce();
});

it('reads the MCTRL300 model and screen topology again when power returns', async () => {
  vi.mocked(master.reload).mockRestore();
  const port = await bridge();
  await vi.advanceTimersByTimeAsync(2000);
  port.power(true);
  await vi.advanceTimersByTimeAsync(35000);
  const expected = [
    expect.objectContaining({
      path: id,
      info: expect.objectContaining({ name: 'MCTRL300' }),
      screens: expect.arrayContaining([expect.objectContaining({ info: expect.any(Object) })]),
      hasDVISignalIn: false,
      connected: true,
    }),
  ];
  expect(await master.getAll()).toEqual(expected);
  port.power(false);
  await vi.advanceTimersByTimeAsync(30000);
  expect(await master.getAll()).toEqual([]);
  port.power(true);
  await vi.advanceTimersByTimeAsync(35000);
  expect(await master.getAll()).toEqual(expected);
  expect(connect).toHaveBeenCalledOnce();
});

it('keeps the pending serial port when a Taurus USB network interface appears', async () => {
  vi.useFakeTimers();
  const localTransport = vi.fn(() => false);
  vi.doMock('../src/localNovastarTransport', () => ({ hasLocalNovastarTransport: localTransport }));
  vi.doMock('electron', () => ({
    app: { on: vi.fn(), once: vi.fn() },
    ipcMain: { on: vi.fn(), handle: vi.fn() },
  }));
  vi.doMock('../src/localGmibSender', () => ({ requireLocalGmibSender: vi.fn() }));
  vi.doMock('../src/bonjour', () => ({ default: { find: () => ({ on: vi.fn(), services: [] }) } }));
  vi.doMock('../src/config', () => ({
    default: { get: () => true, onDidChange: vi.fn() },
    port: 9002,
  }));
  vi.doMock('../src/mainWindow', () => ({}));
  vi.doMock('../src/relaunch', () => ({}));
  vi.doMock('../src/secret', () => ({}));
  vi.spyOn(master, 'open').mockReturnValue(false);
  await import('../src/proxyMiddleware');
  const port = await bridge();
  await vi.advanceTimersByTimeAsync(2000);
  localTransport.mockReturnValue(true);
  port.power(true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(master.open).toHaveBeenCalledOnce();
  expect(port.socket.destroyed).toBe(false);
  expect(add).toHaveBeenCalledOnce();
});
