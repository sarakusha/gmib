import { EventEmitter, once } from 'node:events';
import { createRequire } from 'node:module';
import { type AddressInfo, createServer, Socket } from 'node:net';

import { createNmsRead, getNibusSession, NmsDatagram, NmsValueType, VERSION_ID } from '@nibus/core';
import { NibusService } from '@nibus/service';
import { SerialPort } from 'serialport';
import { afterEach, expect, it, vi } from 'vitest';

import { supportsFeature } from '../../common/capabilities';
import type { ServiceOptions } from '../src/bonjour';
import { CharonMaster } from '../src/charonMaster';
import type { NibusEndpoint } from '../src/nibusMdns';

const gateway: NibusEndpoint = {
  fqdn: 'gateway._nibus._tcp.local',
  name: 'gateway',
  host: 'gateway.local',
  port: 9761,
  referer: { address: '192.0.2.14' },
  addresses: ['192.0.2.14'],
  txt: { platform: 'Charon' },
};
const direct = 'Charon 192.0.2.14:9761';
const relay = direct + ' [GMIB]';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type Discovery = Parameters<CharonMaster['start']>[2];

// Mimic DNS-SD publication/goodbye, keeping the real MasterBrowser decisions,
// NiBUS servers and TCP streams. No packets leave the test machine.
function network() {
  const ads = new Map<string, ServiceOptions & { referer: { address: string } }>();
  const browsers = new Set<EventEmitter>();
  const notify = (event: string) => {
    queueMicrotask(() => browsers.forEach(browser => browser.emit(event)));
  };
  const host = (address: string) =>
    ({
      find() {
        const browser = Object.assign(new EventEmitter(), {
          update: vi.fn(),
          stop: () => browsers.delete(browser),
        });
        Object.defineProperty(browser, 'services', { get: () => [...ads.values()] });
        browsers.add(browser);
        return browser;
      },
      publish(options: ServiceOptions) {
        ads.set(options.name, { ...options, referer: { address } });
        notify('up');
        return {
          stop() {
            ads.delete(options.name);
            notify('down');
          },
        };
      },
    }) as unknown as Discovery;
  return { host, ads };
}
const identity = { identifier: 'gmib-a', version: '5.8.1', rank: 0.2 };
const stub = () =>
  ({ port: 9001, server: { ports: {} }, syncCharonGateways: vi.fn() }) as unknown as NibusService;

it('only subscribes to supported GMIB hosts and never to the gateway TCP port', async () => {
  vi.useFakeTimers();
  expect(supportsFeature('charonMaster', '5.8.0', false)).toBe(true);
  const connect = vi.spyOn(Socket.prototype, 'connect').mockReturnThis();
  const master = new CharonMaster();
  const { host } = network();
  master.start(stub(), identity, host('192.0.2.10'));
  const peer = host('192.0.2.11');
  for (const [version, port, expected] of [
    ['', 9001, 0],
    ['5.8.0', 9001, 0],
    ['5.8.1', 9761, 0],
    ['5.8.1', 9001, 1],
    ['5.9.0', 9101, 2],
  ] as const) {
    const ad = peer.publish({
      name: 'other',
      type: 'gmib-charon',
      port,
      txt: { gateway: 'gateway', role: 'master', identifier: 'other', rank: '0.3', version },
    });
    await Promise.resolve();
    expect(connect).toHaveBeenCalledTimes(expected);
    ad.stop();
    await Promise.resolve();
  }
  master.stop();
});

it('elects a single owner without NovaStar and prefers its master only for gateways that it sees', async () => {
  vi.useFakeTimers();
  vi.spyOn(Socket.prototype, 'connect').mockReturnThis();
  const { host, ads } = network();
  const a = new CharonMaster();
  const b = new CharonMaster();
  const first = stub();
  const second = stub();
  const other = {
    ...gateway,
    name: 'other',
    fqdn: 'other._nibus._tcp.local',
    addresses: ['192.0.2.15'],
  };
  a.start(first, identity, host('192.0.2.10'));
  b.start(second, { ...identity, identifier: 'gmib-b', rank: 0.9 }, host('192.0.2.11'));
  a.sync([gateway]);
  b.sync([gateway, other]);
  await vi.advanceTimersByTimeAsync(2900);
  expect(first.syncCharonGateways).not.toHaveBeenCalledWith([gateway]);
  await vi.advanceTimersByTimeAsync(100);
  expect(first.syncCharonGateways).toHaveBeenLastCalledWith([]);
  expect(second.syncCharonGateways).toHaveBeenLastCalledWith([gateway, other]);
  const names = [...ads.keys()].sort();
  a.setLocalMaster(true);
  expect([...ads.keys()].sort()).toEqual(names);
  await vi.advanceTimersByTimeAsync(3000);
  expect(first.syncCharonGateways).toHaveBeenLastCalledWith([gateway]);
  expect(second.syncCharonGateways).toHaveBeenLastCalledWith([other]);
  a.setLocalMaster(false);
  expect([...ads.keys()].sort()).toEqual(names);
  await vi.advanceTimersByTimeAsync(3000);
  expect(first.syncCharonGateways).toHaveBeenLastCalledWith([]);
  expect(second.syncCharonGateways).toHaveBeenLastCalledWith([gateway, other]);
  a.setLocalMaster(true);
  await vi.advanceTimersByTimeAsync(3000);
  a.stop();
  await vi.advanceTimersByTimeAsync(3000);
  expect(second.syncCharonGateways).toHaveBeenLastCalledWith([gateway, other]);
  b.stop();
  expect(ads.size).toBe(0);
});

it('cancels a pending connection when a gateway disappears or GMIB stops', async () => {
  vi.useFakeTimers();
  const master = new CharonMaster();
  const service = stub();
  master.start(service, identity, network().host('192.0.2.10'));
  master.sync([gateway]);
  master.sync([]);
  await vi.advanceTimersByTimeAsync(30000);
  master.sync([gateway]);
  master.stop();
  await vi.advanceTimersByTimeAsync(30000);
  expect(service.syncCharonGateways).not.toHaveBeenCalledWith([gateway]);
});

it('shares a single Charon socket across three NiBUS servers and hands it off after a master change', async () => {
  vi.stubEnv('NIBUS_PORT', '0');
  vi.stubEnv('NIBUS_HOST', '127.0.0.1');
  const require = createRequire(import.meta.url);
  const fromService = createRequire(require.resolve('@nibus/service'));
  const { usb } = fromService('usb') as { usb: EventEmitter & { getDeviceList(): unknown[] } };
  vi.spyOn(usb, 'on').mockReturnValue(usb);
  vi.spyOn(usb, 'off').mockReturnValue(usb);
  vi.spyOn(usb, 'getDeviceList').mockReturnValue([]);
  vi.spyOn(SerialPort, 'list').mockResolvedValue([]);
  const signals = ['SIGINT', 'SIGTERM'] as const;
  const previous = signals.map(signal => new Set(process.listeners(signal)));
  const nodes = ['192.0.2.10', '192.0.2.11', '192.0.2.12'].map(host => ({
    host,
    master: new CharonMaster(),
    service: new NibusService({ discovery: false, charonDiscovery: false }),
  }));
  const [a, b, c] = nodes;
  const bus: Buffer[] = [];
  const sockets = new Set<Socket>();
  const clients: Socket[] = [];
  let session: ReturnType<typeof getNibusSession> | undefined;
  let accepts = 0;
  let peak = 0;
  const bridge = createServer(socket => {
    accepts++;
    sockets.add(socket);
    peak = Math.max(peak, sockets.size);
    socket.on('data', (data: Buffer) => bus.push(data));
    socket.on('close', () => sockets.delete(socket));
  });
  bridge.listen(0, '127.0.0.1');
  await once(bridge, 'listening');
  const bridgePort = (bridge.address() as AddressInfo).port;
  // Redirect only the synthetic network to loopback. Keep the actual NiBUS
  // server, gateway client, stream framing and port notifications in the test.
  const connect = Socket.prototype.connect;
  vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (
    this: Socket,
    ...args: unknown[]
  ) {
    const [port, host] = args;
    if (typeof host === 'string' && host.startsWith('192.0.2.')) {
      return Reflect.apply(connect, this, [
        port === 9761 ? bridgePort : port,
        '127.0.0.1',
        ...args.slice(2),
      ]) as Socket;
    }
    return Reflect.apply(connect, this, args) as Socket;
  });
  try {
    for (const { service } of nodes) await service.start();
    const portOf = (node: typeof a) => (JSON.parse(node.service.server.path) as AddressInfo).port;
    const discovery = network();
    function elect(owner: typeof a) {
      for (const node of nodes) node.master.setLocalMaster(node === owner);
    }
    const controls: { destroy(): void }[] = [];
    a.service.server.on('connection', socket => controls.push(socket));
    elect(a);
    for (const node of nodes) {
      Object.defineProperty(node.service, 'port', { value: portOf(node) });
      node.master.start(
        node.service,
        { ...identity, identifier: node.host },
        discovery.host(node.host),
      );
      // One client cannot see gateway advertisements directly.
      node.master.sync(node === c ? [] : [gateway]);
    }
    const paths = (node: typeof a) => Object.keys(node.service.server.ports);
    await vi.waitFor(
      () => {
        expect(paths(a)).toEqual([direct]);
        expect(paths(b)).toEqual([relay]);
        expect(paths(c)).toEqual([relay]);
      },
      { timeout: 5000 },
    );
    expect(accepts).toBe(1);

    // A follower never exposes the master's unrelated USB ports or another relay.
    const info = a.service.server.ports[direct].toJSON();
    for (const path of ['COM4', relay, 'Charon 192.0.2.15:8080']) {
      await a.service.server.broadcast('add', { ...info, portInfo: { ...info.portInfo, path } });
    }
    await a.service.server.broadcast('add', info);
    const open = (node: typeof a) => {
      const client = new Socket().connect(portOf(node), '127.0.0.1');
      clients.push(client);
      client.write(relay);
      return client;
    };
    const first = open(b);
    const second = open(c);
    const one = createNmsRead('::F3:06', 2).raw;
    const two = createNmsRead('::F3:07', 3).raw;
    first.write(one.subarray(0, 7));
    second.write(two);
    await vi.waitFor(() => expect(Buffer.concat(bus)).toEqual(two));
    first.write(one.subarray(7));
    await vi.waitFor(() => expect(Buffer.concat(bus)).toEqual(Buffer.concat([two, one])));
    const replies = Promise.all([once(first, 'data'), once(second, 'data')]);
    for (const socket of sockets) socket.write(two);
    expect(await replies).toEqual([[two], [two]]);
    expect(nodes.map(paths)).toEqual([[direct], [relay], [relay]]);
    expect(accepts).toBe(1);

    // A control socket can drop while both machines remain visible over mDNS.
    // Retry through the same master even if the follower sees the gateway.
    expect(controls).toHaveLength(2);
    controls.forEach(socket => socket.destroy());
    await vi.waitFor(() => expect(nodes.map(paths)).toEqual([[direct], [], []]));
    await vi.waitFor(() => expect(nodes.map(paths)).toEqual([[direct], [relay], [relay]]), {
      timeout: 5000,
    });
    expect(accepts).toBe(1);

    a.master.sync([]);
    await vi.waitFor(() => expect(nodes.map(paths)).toEqual([[], [], []]));
    a.master.sync([gateway]);
    await vi.waitFor(() => expect(nodes.map(paths)).toEqual([[direct], [relay], [relay]]), {
      timeout: 5000,
    });
    elect(b);
    await vi.waitFor(() => expect(nodes.map(paths)).toEqual([[relay], [direct], [relay]]), {
      timeout: 5000,
    });
    expect(accepts).toBe(3);
    expect(peak).toBe(1);
    expect(sockets.size).toBe(1);
    const forward = vi.spyOn(b.service.server.ports[direct], 'addConnection');
    open(c).write(two);
    await vi.waitFor(() => expect(Buffer.concat(bus)).toEqual(Buffer.concat([two, one, two])));
    // Losing just the data stream must re-announce the port on that client.
    forward.mock.calls[0][0].destroy();
    await vi.waitFor(() => expect(nodes.map(paths)).toEqual([[relay], [direct], []]));
    await vi.waitFor(() => expect(nodes.map(paths)).toEqual([[relay], [direct], [relay]]), {
      timeout: 5000,
    });

    // Check the same automatic gateway identification that the preload uses.
    const [hardware] = sockets;
    const found = vi.fn();
    hardware.once('data', (data: Buffer) => {
      const request = new NmsDatagram(data);
      const response = new NmsDatagram({
        service: request.service,
        id: VERSION_ID,
        source: '::F3:06',
        destination: request.source,
        isResponse: true,
        nms: Buffer.from([0, NmsValueType.UInt32, 2, 0, 0x01, 0xc1]),
      });
      hardware.write(response.raw);
    });
    session = getNibusSession(portOf(c), '127.0.0.1');
    session.on('found', found);
    expect(await session.start()).toBe(1);
    await vi.waitFor(
      () =>
        expect(found).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            category: 'charon',
            connection: expect.objectContaining({ path: relay }),
          }),
        ),
      { timeout: 4000 },
    );
    expect(accepts).toBe(3);
  } finally {
    session?.close();
    clients.forEach(socket => socket.destroy());
    nodes.forEach(node => node.master.stop());
    await Promise.all(nodes.map(node => node.service.stop()));
    sockets.forEach(socket => socket.destroy());
    bridge.close();
    signals.forEach((signal, index) => {
      process.listeners(signal).forEach(listener => {
        if (!previous[index]?.has(listener)) process.off(signal, listener);
      });
    });
  }
}, 30000);
