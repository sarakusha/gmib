import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import { afterEach, expect, it, vi } from 'vitest';
import { SerialPort } from 'serialport';

const require = createRequire(import.meta.url);
const requireFromService = createRequire(require.resolve('@nibus/service'));
const { usb } = requireFromService('usb') as { usb: EventEmitter & { getDeviceList(): unknown[] } };
const signals = ['SIGINT', 'SIGTERM'] as const;
const existingSignalListeners = signals.map(signal => new Set(process.listeners(signal)));
const nova = {
  path: '/dev/ttyNOVA',
  vendorId: '10c4',
  productId: 'ea60',
  serialNumber: 'NOVA-test',
};

let service: import('@nibus/service').NibusService | undefined;

afterEach(async () => {
  await service?.stop();
  service = undefined;
  signals.forEach((signal, index) => {
    process.listeners(signal).forEach(listener => {
      if (!existingSignalListeners[index]?.has(listener)) process.off(signal, listener);
    });
  });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const startService = async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const usbEvents = new EventEmitter();
  vi.spyOn(usb, 'on').mockImplementation((event, listener) => {
    usbEvents.on(event, listener);
    return usb;
  });
  vi.spyOn(usb, 'off').mockImplementation((event, listener) => {
    usbEvents.off(event, listener);
    return usb;
  });
  vi.spyOn(usb, 'getDeviceList').mockReturnValue([]);
  const listPorts = vi.spyOn(SerialPort, 'list').mockResolvedValue([]);
  type BindingPort = Awaited<ReturnType<typeof SerialPort.binding.open>>;
  const openedPort = {
    isOpen: true,
    close: async () => {},
    read: () => new Promise<never>(() => {}),
  } as BindingPort;
  const { promise: opened, resolve: finishOpening } = Promise.withResolvers<BindingPort>();
  const open = vi
    .spyOn(SerialPort.binding, 'open')
    .mockRejectedValueOnce(new Error(`Error: Resource busy, cannot open ${nova.path}`))
    .mockReturnValue(opened);
  const { NibusService } = await import('@nibus/service');
  service = new NibusService({ discovery: false });
  vi.spyOn(service.server, 'listen').mockResolvedValue();
  const server = service.server;
  const broadcast = vi.spyOn(server, 'broadcast');
  const send = vi.spyOn(server, 'send').mockResolvedValue();
  const listedPorts = (): unknown => {
    const client = new Socket();
    server.emit('connection', client);
    client.destroy();
    return send.mock.calls.find(([socket, event]) => socket === client && event === 'ports')?.[2];
  };
  await service.start();

  const plugIn = async () => {
    const device = {
      deviceDescriptor: { idVendor: 0x10c4, idProduct: 0xea60 },
      serialNumber: nova.serialNumber,
    };
    listPorts.mockResolvedValue([nova]);
    usbEvents.emit('attach', device);
    await vi.advanceTimersByTimeAsync(2000);
    return () => {
      listPorts.mockResolvedValue([]);
      usbEvents.emit('detach', device);
    };
  };
  return { broadcast, listedPorts, open, plugIn, finishOpening: () => finishOpening(openedPort) };
};

const readyPort = expect.objectContaining({
  portInfo: expect.objectContaining({ path: nova.path, category: 'novastar' }),
});

it('publishes the NOVA port once only after the transient open failure recovers', async () => {
  const { broadcast, listedPorts, open, plugIn, finishOpening } = await startService();
  await plugIn();
  expect(open).toHaveBeenCalledOnce();
  expect(listedPorts()).toEqual([]);
  expect(broadcast).not.toHaveBeenCalled();

  await expect.poll(() => open.mock.calls.length, { timeout: 3000 }).toBe(2);
  expect(listedPorts()).toEqual([]);
  expect(broadcast).not.toHaveBeenCalled();

  finishOpening();
  await vi.advanceTimersByTimeAsync(0);
  expect(listedPorts()).toEqual([readyPort]);
  expect(broadcast.mock.calls).toEqual([['add', readyPort]]);
});

it('cancels the pending NOVA retry on detach and opens the port on a later attach', async () => {
  const { broadcast, listedPorts, open, plugIn, finishOpening } = await startService();
  const unplug = await plugIn();
  expect(open).toHaveBeenCalledOnce();

  unplug();
  // The service uses a real abortable timer for its 500 ms retry.
  await delay(600);
  expect(open).toHaveBeenCalledOnce();
  expect(listedPorts()).toEqual([]);
  expect(broadcast).not.toHaveBeenCalled();

  await plugIn();
  expect(open).toHaveBeenCalledTimes(2);
  finishOpening();
  await vi.advanceTimersByTimeAsync(0);
  expect(listedPorts()).toEqual([readyPort]);
  expect(broadcast.mock.calls).toEqual([['add', readyPort]]);
});
