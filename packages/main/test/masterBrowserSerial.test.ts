import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { connect, type Socket } from 'net';
import type * as Net from 'net';
import { Duplex } from 'node:stream';
import { Packet, RESPONSE } from '@novastar/codec';
import AddressMapping from '@novastar/native/AddressMapping';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Novastar } from '../../common/novastar';
import master from '../src/MasterBrowser';

vi.mock('net', async importOriginal => ({
  ...(await importOriginal<typeof Net>()),
  connect: vi.fn(),
}));
vi.mock('../src/screen', () => ({}));
vi.mock('../src/licenseState', () => ({}));
vi.mock('../src/localConfig', () => ({ default: { get: () => 'local' } }));

const topology = readFileSync(new URL('./fixtures/novastar-test.scr', import.meta.url));
const id = '/COM4';
const attach = () => master.createSerialConnection('COM4', 9001, 'localhost');

// NiBUS keeps the bridge open even when the sender is off. Exercise the real
// NovaStar encoder, response decoder and timeout with a sender that has no DVI.
async function bridge(initialPower = false) {
  let powered = initialPower;
  const requests: number[] = [];
  const socket = new Duplex({
    read() {},
    write(chunk: Buffer, _, done) {
      if (chunk.toString() !== 'COM4') {
        const request = new Packet(chunk);
        requests.push(request.address);
        if (powered && request.destination === 0) {
          const reply = new Packet(Packet.baseSize + request.length);
          reply.head = RESPONSE;
          reply.serno = request.serno;
          reply.destination = request.source;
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
  vi.mocked(connect).mockReturnValueOnce(socket as Socket);
  const ready = attach();
  socket.emit('connect');
  await ready;
  return {
    socket,
    requests,
    power: (on: boolean) => {
      powered = on;
    },
  };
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
  await master.close();
  master.removeAllListeners();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('waits for power, loses it and recovers again without reconnecting the USB bridge', async () => {
  const port = await bridge();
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
  vi.doMock('electron', () => ({ app: { on: vi.fn(), once: vi.fn() }, ipcMain: { on: vi.fn() } }));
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
