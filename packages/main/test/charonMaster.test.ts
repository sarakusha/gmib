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
  const ads = new Map<
    string,
    ServiceOptions & { referer: { address: string }; addresses: string[] }
  >();
  const browsers = new Set<EventEmitter>();
  const notify = (event: string) => {
    queueMicrotask(() => browsers.forEach(browser => browser.emit(event)));
  };
  const host = (address: string, addresses: string[] = []) =>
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
        ads.set(options.name, { ...options, referer: { address }, addresses });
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
      txt: { gateway: '192.0.2.14', role: 'master', identifier: 'other', rank: '0.3', version },
    });
    await Promise.resolve();
    expect(connect).toHaveBeenCalledTimes(expected);
    ad.stop();
    await Promise.resolve();
  }
  master.stop();
});

it('tries the advertised GMIB addresses behind an mDNS reflector and keeps the working one', async () => {
  vi.useFakeTimers();
  const connect = vi.spyOn(Socket.prototype, 'connect').mockReturnThis();
  const { host } = network();
  const master = new CharonMaster();
  const service = stub();
  master.start(service, identity, host('192.0.2.43'));
  master.sync([gateway]);
  const addresses = ['fe80::1', '192.0.2.14', '192.0.2.100', '192.0.2.100', '192.0.2.24'];
  const peer = host('192.0.2.81', addresses);
  const ad = {
    name: 'other',
    type: 'gmib-charon',
    port: 9001,
    txt: {
      gateway: '192.0.2.14',
      role: 'master',
      identifier: 'other',
      rank: '0.3',
      version: '5.8.2',
    },
  };
  peer.publish(ad);
  await Promise.resolve();
  expect(connect.mock.calls.map(args => args.slice(0, 2))).toEqual([[9001, '192.0.2.100']]);
  // The first network is unreachable. The second serves the physical Charon port.
  await vi.advanceTimersByTimeAsync(3000);
  expect(connect.mock.calls.map(args => args.slice(0, 2))).toEqual([
    [9001, '192.0.2.100'],
    [9001, '192.0.2.24'],
  ]);
  const socket = connect.mock.instances[1];
  service.server.broadcast = vi.fn().mockResolvedValue(undefined);
  socket.emit('ports', [
    {
      portInfo: { path: direct, category: 'charon' },
      description: { category: 'charon', mib: 'charon' },
    },
  ]);
  expect(master.list().discovered).toEqual([
    { address: '192.0.2.14', remember: false, status: 'relay', owner: '192.0.2.24' },
  ]);
  const client = new Socket();
  service.server.ports[relay].addConnection(client);
  expect(connect.mock.calls[2].slice(0, 2)).toEqual([9001, '192.0.2.24']);
  addresses.reverse();
  peer.publish(ad);
  await Promise.resolve();
  expect(connect).toHaveBeenCalledTimes(3);
  expect(service.syncCharonGateways).toHaveBeenLastCalledWith([]);
  socket.emit('close');
  await vi.advanceTimersByTimeAsync(3000);
  expect(connect.mock.calls[3].slice(0, 2)).toEqual([9001, '192.0.2.24']);
  master.stop();
  await vi.advanceTimersByTimeAsync(30000);
  expect(connect).toHaveBeenCalledTimes(4);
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
    referer: { address: '192.0.2.15' },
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

it('does not let a higher ranked manual entry displace the host that can see the gateway', async () => {
  vi.useFakeTimers();
  vi.spyOn(Socket.prototype, 'connect').mockReturnThis();
  const { host } = network();
  const a = new CharonMaster();
  const b = new CharonMaster();
  const first = stub();
  const second = stub();
  a.start(first, identity, host('192.0.2.10'));
  a.sync([gateway]);
  await vi.advanceTimersByTimeAsync(3000);
  expect(first.syncCharonGateways).toHaveBeenLastCalledWith([gateway]);
  b.setLocalMaster(true);
  b.setManual(new Map([['192.0.2.14', true]]));
  b.start(second, { ...identity, identifier: 'gmib-b', rank: 0.9 }, host('192.0.2.11'));
  await vi.advanceTimersByTimeAsync(6000);
  expect(first.syncCharonGateways).toHaveBeenLastCalledWith([gateway]);
  expect(second.syncCharonGateways).toHaveBeenLastCalledWith([]);
  a.stop();
  await vi.advanceTimersByTimeAsync(3000);
  expect(second.syncCharonGateways).toHaveBeenLastCalledWith([
    expect.objectContaining({ addresses: ['192.0.2.14'], port: 9761 }),
  ]);
  b.stop();
});

it('bounds retries when BUSY has no usable owner and cancels them on removal', async () => {
  vi.useFakeTimers();
  const connect = vi.spyOn(Socket.prototype, 'connect').mockReturnThis();
  const master = new CharonMaster();
  const service = stub();
  master.start(service, identity, network().host('192.0.2.10'));
  master.sync([gateway]);
  await vi.advanceTimersByTimeAsync(3000);
  const reject = () => {
    const receive = service.prepareCharon!(new Socket(), '192.0.2.14', vi.fn());
    // A redirect to the gateway itself should never open a control channel.
    receive(Buffer.from('BUSY 192.0.2.14\r\n'));
  };
  reject();
  master.sync([{ ...gateway, announced: true }]);
  await vi.advanceTimersByTimeAsync(17000);
  expect(service.syncCharonGateways).toHaveBeenLastCalledWith([]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(service.syncCharonGateways).toHaveBeenLastCalledWith([{ ...gateway, announced: false }]);
  reject();
  master.sync([]);
  await vi.advanceTimersByTimeAsync(30000);
  expect(service.syncCharonGateways).toHaveBeenLastCalledWith([]);
  expect(connect).not.toHaveBeenCalled();
  master.stop();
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

async function openNetwork() {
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
  const stats = { accepts: 0, peak: 0, busy: 0 };
  const bridge = createServer(socket => {
    if (sockets.size) {
      stats.busy++;
      socket.on('error', () => {});
      socket.write('BU');
      setTimeout(() => socket.end('SY ' + a.host + '\r\n'), 25);
      return;
    }
    stats.accepts++;
    sockets.add(socket);
    stats.peak = Math.max(stats.peak, sockets.size);
    socket.on('data', (data: Buffer) => bus.push(data));
    socket.on('close', () => sockets.delete(socket));
  });
  bridge.listen(0, '127.0.0.1');
  await once(bridge, 'listening');
  const bridgePort = (bridge.address() as AddressInfo).port;
  // Redirect only the synthetic network to loopback. Keep the actual NiBUS
  // server, gateway client, stream framing and port notifications in the test.
  const portOf = (node: typeof a) => (JSON.parse(node.service.server.path) as AddressInfo).port;
  const paths = (node: typeof a) => Object.keys(node.service.server.ports);
  const connect = Socket.prototype.connect;
  vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (
    this: Socket,
    ...args: unknown[]
  ) {
    const [port, host] = args;
    if (typeof host === 'string' && host.startsWith('192.0.2.')) {
      return Reflect.apply(connect, this, [
        port === 9761 ? bridgePort : port === 9001 && host === a.host ? portOf(a) : port,
        '127.0.0.1',
        ...args.slice(2),
      ]) as Socket;
    }
    return Reflect.apply(connect, this, args) as Socket;
  });
  const close = async () => {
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
  };
  try {
    for (const { service } of nodes) await service.start();
    for (const node of nodes) Object.defineProperty(node.service, 'port', { value: portOf(node) });
    return { nodes, a, b, c, stats, bus, clients, sockets, portOf, paths, close };
  } catch (error) {
    await close();
    throw error;
  }
}

it('shares a single Charon socket across three NiBUS servers and hands it off after a master change', async () => {
  const { nodes, a, b, c, stats, bus, clients, sockets, portOf, paths, close } =
    await openNetwork();
  let session: ReturnType<typeof getNibusSession> | undefined;
  try {
    const discovery = network();
    function elect(owner: typeof a) {
      for (const node of nodes) node.master.setLocalMaster(node === owner);
    }
    const controls: { destroy(): void }[] = [];
    a.service.server.on('connection', socket => controls.push(socket));
    elect(a);
    for (const node of nodes) {
      node.master.start(
        node.service,
        { ...identity, identifier: node.host },
        discovery.host('192.0.2.81', [node.host]),
      );
      // One client cannot see gateway advertisements directly.
      node.master.sync(node === c ? [] : [gateway]);
    }
    await vi.waitFor(
      () => {
        expect(paths(a)).toEqual([direct]);
        expect(paths(b)).toEqual([relay]);
        expect(paths(c)).toEqual([relay]);
      },
      { timeout: 5000 },
    );
    expect(stats.accepts).toBe(1);

    // A follower never exposes the master's unrelated USB ports or another relay.
    const info = a.service.server.ports[direct].toJSON();
    for (const path of ['COM4', relay, 'Charon 192.0.2.15:8080', 'Charon 192.0.2.15:9761']) {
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
    expect(stats.accepts).toBe(1);

    // A control socket can drop while both machines remain visible over mDNS.
    // Retry through the same master even if the follower sees the gateway.
    expect(controls).toHaveLength(2);
    controls.forEach(socket => socket.destroy());
    await vi.waitFor(() => expect(nodes.map(paths)).toEqual([[direct], [], []]));
    await vi.waitFor(() => expect(nodes.map(paths)).toEqual([[direct], [relay], [relay]]), {
      timeout: 5000,
    });
    expect(stats.accepts).toBe(1);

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
    expect(stats.accepts).toBe(3);
    expect(stats.peak).toBe(1);
    expect(stats.busy).toBe(0);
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
    expect(stats.accepts).toBe(3);
  } finally {
    session?.close();
    await close();
  }
}, 30000);

it('merges manual and mDNS addresses, follows BUSY across subnets and takes over after owner loss', async () => {
  const { nodes, a, b, c, stats, paths, portOf, bus, clients, close } = await openNetwork();
  const address = '192.0.2.14';
  const subnet = network();
  try {
    a.master.setManual(new Map([[address, true]]));
    a.master.start(a.service, identity, network().host(a.host));
    await vi.waitFor(() => expect(paths(a)).toEqual([direct]), { timeout: 5000 });
    const port = a.service.server.ports[direct];
    a.master.sync([gateway]);
    expect(a.master.list()).toEqual({
      manual: [{ address, remember: true, status: 'direct' }],
      discovered: [],
    });
    a.master.sync([{ ...gateway, addresses: ['192.0.2.19', address] }]);
    expect(a.master.list().discovered).toEqual([]);
    a.master.setManual(new Map());
    expect(a.master.list().discovered).toEqual([{ address, remember: false, status: 'direct' }]);
    a.master.setManual(new Map([[address, false]]));
    a.master.sync([]);
    expect(a.service.server.ports[direct]).toBe(port);
    expect(stats.accepts).toBe(1);

    // Only B can see the gateway. C sees B and must follow its redirect without
    // relaying twice or making another connection to the Charon itself.
    const announcements = vi.spyOn(b.service.server, 'broadcast');
    b.master.start(b.service, { ...identity, identifier: b.host }, subnet.host(b.host));
    c.master.start(c.service, { ...identity, identifier: c.host }, subnet.host(c.host));
    b.master.sync([gateway]);
    await vi.waitFor(() => expect(nodes.map(paths)).toEqual([[direct], [relay], [relay]]), {
      timeout: 6000,
    });
    expect(c.master.list().discovered[0]).toMatchObject({
      address,
      status: 'relay',
      owner: a.host,
    });
    expect(b.master.list().discovered[0]).toMatchObject({ status: 'relay', owner: a.host });
    expect(announcements).not.toHaveBeenCalledWith(
      'add',
      expect.objectContaining({
        portInfo: expect.objectContaining({ path: direct }),
      }),
    );
    b.master.setManual(new Map([[address, true]]));
    b.master.sync([]);
    b.master.sync([{ ...gateway, announced: true }]);
    expect(b.master.list().manual[0]).toMatchObject({ status: 'relay', owner: a.host });
    const client = new Socket().connect(portOf(c), '127.0.0.1');
    clients.push(client);
    client.write(relay);
    const frame = createNmsRead('::F3:06', 2).raw;
    client.write(frame);
    await vi.waitFor(() => expect(Buffer.concat(bus)).toEqual(frame));
    expect(stats).toEqual({ accepts: 1, peak: 1, busy: 1 });

    a.master.setManual(new Map());
    await vi.waitFor(() => expect(nodes.map(paths)).toEqual([[], [direct], [relay]]), {
      timeout: 11000,
    });
    expect(stats).toEqual({ accepts: 2, peak: 1, busy: 1 });
    b.master.setManual(new Map());
    expect(paths(b)).toEqual([direct]);
    b.master.sync([]);
    await vi.waitFor(() => expect(nodes.map(paths)).toEqual([[], [], []]));
  } finally {
    await close();
  }
}, 30000);
