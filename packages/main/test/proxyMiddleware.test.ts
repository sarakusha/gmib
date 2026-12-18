import { EventEmitter, once } from 'node:events';
import type { ClientRequest, IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import express from 'express';
import { createProxyMiddleware, type Options } from 'http-proxy-middleware';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const service = {
  fqdn: 'novastar-remote._novastar._tcp.local',
  referer: { address: '192.168.23.20' },
  addresses: ['192.168.20.43'],
  port: 9002,
  txt: { role: 'master', identifier: 'remote', rank: '1' },
};

const app = new EventEmitter();
const ipc = Object.assign(new EventEmitter(), { handle: vi.fn() });
const openGmibLink = vi.fn();
const requireLocalGmibSender = vi.fn();
const getOutgoingSecret = vi.fn<() => Promise<Buffer | undefined>>();
const usb = { path: '/COM4', isSerial: true, connected: true };
const t60 = { path: 'taurus:123', taurus: { address: '192.168.0.10' } };
const browser = Object.assign(new EventEmitter(), {
  services: [] as (typeof service)[],
  update: vi.fn(),
});
const publish = vi.fn(() => ({ updateTxt: vi.fn(), stop: (done: () => void) => done() }));
const createProxy = vi.fn((options: Options) => createProxyMiddleware(options));
const master = {
  rank: 0.1,
  emit: vi.fn(),
  discoverSerial: vi.fn(async () => {}),
  getLocalSerials: vi.fn(async () => [usb]),
  closeNetwork: vi.fn(),
  registerGmibAddresses: vi.fn(),
  unregisterGmibAddresses: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
  charon: { setLocalMaster: vi.fn() },
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.resetModules();
  vi.clearAllMocks();
  browser.services = [];
  browser.update.mockReset();
  getOutgoingSecret.mockResolvedValue(undefined);
  vi.doMock('electron', () => ({ app, ipcMain: ipc }));
  vi.doMock('http-proxy-middleware', () => ({ createProxyMiddleware: createProxy }));
  vi.doMock('../src/bonjour', () => ({ default: { find: () => browser, publish } }));
  vi.doMock('../src/MasterBrowser', () => ({
    default: master,
    isLocalhost: (address: string) => address === '192.168.23.24',
  }));
  vi.doMock('../src/localNovastarTransport', () => ({ hasLocalNovastarTransport: () => false }));
  vi.doMock('../src/config', () => ({
    default: { get: () => false, onDidChange: vi.fn() },
    port: 9002,
  }));
  vi.doMock('../src/localConfig', () => ({ default: { get: () => 'local' } }));
  vi.doMock('../src/mainWindow', () => ({
    openGmibLink,
  }));
  vi.doMock('../src/relaunch', () => ({}));
  vi.doMock('../src/secret', () => ({ getOutgoingSecret }));
  vi.doMock('../src/localGmibSender', () => ({ requireLocalGmibSender }));
  await import('../src/proxyMiddleware');
});

afterEach(() => {
  app.emit('before-quit');
  ipc.removeAllListeners();
  app.removeAllListeners();
  browser.removeAllListeners();
  vi.useRealTimers();
});

it.each([
  { addresses: ['192.168.20.43'], expected: '192.168.20.43' },
  { addresses: ['fe80::1', '192.168.20.43'], expected: '192.168.20.43' },
  { addresses: ['192.168.20.43', '192.168.23.20'], expected: '192.168.23.20' },
  { addresses: [], expected: '192.168.23.20' },
])('uses $expected for a NovaStar master advertising $addresses', ({ addresses, expected }) => {
  browser.emit('up', { ...service, addresses });
  expect(createProxy).toHaveBeenCalledWith(
    expect.objectContaining({ target: `http://${expected}:9002/api/novastar` }),
  );
  expect(master.registerGmibAddresses).toHaveBeenCalledWith(
    service.fqdn,
    addresses.length ? addresses.filter(address => address.startsWith('192.')) : [expected],
  );
});

it('ignores a reflected local announcement on arrival and during the election', async () => {
  const self = { ...service, addresses: ['192.168.23.24'] };
  browser.services = [self];
  browser.emit('up', self);
  browser.emit('update', {
    ...service,
    addresses: [],
    txt: { ...service.txt, identifier: 'local' },
  });
  await vi.advanceTimersByTimeAsync(8100);
  expect(createProxy).not.toHaveBeenCalled();
  expect(master.open).toHaveBeenCalledOnce();
  expect(master.emit).toHaveBeenCalledExactlyOnceWith('novastarSourceChanged');
});

it('waits for synchronous mDNS expiry to finish before starting a single local election', async () => {
  browser.emit('up', service);
  let expiring = false;
  let reentered = false;
  browser.update.mockImplementation(() => {
    if (expiring) {
      reentered = true;
      return;
    }
    // bonjour-service emits down before it finishes filtering the expired records.
    expiring = true;
    browser.emit('down', service);
    expiring = false;
    browser.update.mockReset();
  });
  browser.update();
  expect(reentered).toBe(false);
  await vi.advanceTimersByTimeAsync(8100);
  expect(master.open).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledOnce();
});

it('recognizes the same master when its last announcement expires on another interface', async () => {
  browser.emit('up', service);
  browser.emit('down', { ...service, addresses: ['192.168.23.11'] });
  await vi.advanceTimersByTimeAsync(3100);
  expect(master.open).toHaveBeenCalledOnce();
});

it('refreshes the network snapshot after a master change, including promotion by TXT update', async () => {
  browser.emit('up', { ...service, txt: { ...service.txt, role: 'candidate' } });
  await vi.advanceTimersByTimeAsync(1200);
  expect(master.emit).not.toHaveBeenCalled();
  browser.emit('update', service);
  browser.emit('update', service);
  await vi.advanceTimersByTimeAsync(1200);
  expect(master.emit).toHaveBeenCalledExactlyOnceWith('novastarSourceChanged');
  browser.emit('down', service);
  await vi.advanceTimersByTimeAsync(4200);
  expect(master.open).toHaveBeenCalledOnce();
  expect(master.emit.mock.calls).toEqual([['novastarSourceChanged'], ['novastarSourceChanged']]);
});

it('limits TCP connection time without timing out a connected controller operation', async () => {
  browser.emit('up', service);
  const { on } = createProxy.mock.calls[0][0];
  const start = () => {
    const request = Object.assign(new EventEmitter(), {
      socket: Object.assign(new EventEmitter(), { connecting: true }),
      removeHeader: vi.fn(),
      destroy: vi.fn(),
    });
    on!.proxyReq!(
      request as unknown as ClientRequest,
      {} as IncomingMessage,
      {} as ServerResponse,
      {},
    );
    return request;
  };
  const stalled = start();
  const connected = start();
  connected.socket.emit('connect');
  const closed = start();
  closed.emit('close');
  await vi.advanceTimersByTimeAsync(6000);
  expect(stalled.destroy).toHaveBeenCalledWith(expect.any(Error));
  expect(connected.destroy).not.toHaveBeenCalled();
  expect(closed.destroy).not.toHaveBeenCalled();
});

it.each([
  [undefined, true, 404],
  ['5.8.0', false, 404],
  ['5.8.1', true, 204],
  ['5.9.0', true, 204],
] as const)(
  'gates Taurus configuration and mapping at the master version %s',
  async (version, shouldForward, expected) => {
    const { default: router } = await import('../src/proxyMiddleware');
    const forwarded: string[] = [];
    const host = express().use(router);
    host.use('/api/novastar', (req, res) => {
      forwarded.push(req.path);
      // Without a version the remote endpoint itself may return 404.
      res.sendStatus(version === undefined ? 404 : 204);
    });
    const server = host.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const { port } = server.address() as AddressInfo;
      browser.emit('up', {
        ...service,
        addresses: ['127.0.0.1'],
        port,
        txt: { ...service.txt, version },
      });
      const paths = [
        '/configuration/taurus/read',
        '/configuration/taurus/apply-card',
        '/configuration/taurus/calibration',
        '/configuration/calibration',
        '/taurus/mapping',
      ];
      for (const path of paths) {
        const result = await fetch(`http://127.0.0.1:${port}/novastar${path}`, {
          method: path === '/taurus/mapping' ? 'PUT' : 'POST',
          signal: AbortSignal.timeout(2500),
        });
        expect(result.status).toBe(expected);
      }
      expect(forwarded).toEqual(shouldForward ? paths : []);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  },
);

it.each([false, true])(
  'finishes a failed search when the master has already changed: %s',
  async changed => {
    const { default: router } = await import('../src/proxyMiddleware');
    const host = express().use(router);
    const upstream = new EventEmitter();
    host.post('/api/novastar/discover', req => upstream.emit('request', req));
    host.get('/novastar', (_req, res) => res.json(['local']));
    const server = host.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const { port } = server.address() as AddressInfo;
      const remote = { ...service, addresses: ['127.0.0.1'], port };
      browser.emit('up', remote);
      const url = `http://127.0.0.1:${port}/novastar`;
      const arrived = once(upstream, 'request');
      const result = fetch(url + '/discover', {
        method: 'POST',
        signal: AbortSignal.timeout(2500),
      });
      const [request] = (await arrived) as [IncomingMessage];
      if (changed) {
        browser.emit('down', remote);
        await vi.advanceTimersByTimeAsync(3100);
        expect(master.open).toHaveBeenCalledOnce();
      }
      request.socket.destroy();
      expect((await result).status).toBe(502);
      if (!changed) await vi.advanceTimersByTimeAsync(6100);
      const list = await fetch(url, { signal: AbortSignal.timeout(2500) });
      expect(await list.json()).toEqual(['local']);
      await vi.advanceTimersByTimeAsync(6100);
      expect(master.open).toHaveBeenCalledOnce();
    } finally {
      server.closeAllConnections();
      server.close();
    }
  },
);

async function withFollower(
  action: (url: string, upstream: express.Express, announce: () => void) => Promise<void>,
) {
  const { default: router } = await import('../src/proxyMiddleware');
  const app = express();
  app.use(express.json(), router);
  app.use('/novastar', (_req, res) => res.status(200).send('local'));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const remote = { ...service, addresses: ['127.0.0.1'], port };
    await action('http://127.0.0.1:' + port + '/novastar', app, () => browser.emit('up', remote));
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

it('keeps USB registration and commands local before election and with an unauthorized master', async () => {
  await withFollower(async (url, upstream, announce) => {
    const forwarded: string[] = [];
    upstream.use('/api/novastar', (req, res) => {
      forwarded.push(req.path);
      res.status(401).json({ identifier: 'remote' });
    });
    const post = (path: string, device: string) =>
      fetch(url + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: device }),
        signal: AbortSignal.timeout(2000),
      });
    expect(await (await post('/serial', 'COM4')).text()).toBe('local');
    announce();
    for (const [path, device] of [
      ['/serial', '/dev/tty.usbserial'],
      ['/reload', '/COM4'],
      ['/telemetry/start', '/dev/tty.usbserial'],
      ['/configuration/apply-card', '/COM4'],
      ['/configuration/calibration', '/COM4'],
    ])
      expect(await (await post(path, device)).text()).toBe('local');
    expect((await post('/discover', '')).status).toBe(401);
    expect(master.discoverSerial).toHaveBeenCalledOnce();
    const snapshot = await fetch(url);
    expect(snapshot.status).toBe(200);
    expect(snapshot.headers.get('x-novastar-status')).toBe('auth');
    expect(snapshot.headers.get('x-from')).toBe(new URL(url).host);
    expect(await snapshot.json()).toEqual([usb]);
    expect(forwarded).toEqual(['/discover', '/']);
    expect(master.open).not.toHaveBeenCalled();
  });
});

it('offers only the elected master, refreshes after login and never imports its USB addresses', async () => {
  const { default: sign } = await import('../../common/generateSignature');
  await withFollower(async (url, upstream, announce) => {
    upstream.get('/api/novastar', (req, res) => {
      const expected = sign(
        Buffer.from('1234', 'hex'),
        'GET',
        '/api/novastar',
        Number(req.headers['x-ni-timestamp']),
      );
      if (
        req.headers['x-ni-identifier'] !== 'local' ||
        req.headers['x-ni-signature'] !== expected
      ) {
        res.status(401).end();
        return;
      }
      res.json([
        usb,
        { path: '/dev/tty.old' },
        { path: '192.168.20.43/COM5', isSerial: true },
        t60,
      ]);
    });
    announce();
    const { host, port } = new URL(url);
    const open = ipc.handle.mock.calls.find(([key]) => key === 'openNovastarMaster')![1];
    const sender = {};
    expect(open(sender, '192.168.20.55:9002')).toBe(false);
    expect(openGmibLink).not.toHaveBeenCalled();
    expect((await fetch(url)).headers.get('x-novastar-status')).toBe('auth');
    expect(open(sender, host)).toBe(true);
    expect(requireLocalGmibSender).toHaveBeenCalledWith(sender);
    expect(openGmibLink).toHaveBeenCalledExactlyOnceWith({
      host: '127.0.0.1',
      port: Number(port) - 1,
    });
    master.emit.mockClear();
    ipc.emit('setRemoteSecret', {}, 'other', 0x1234n);
    expect(master.emit).not.toHaveBeenCalled();
    ipc.emit('setRemoteSecret', {}, 'remote', 0x1234n);
    expect(master.emit).toHaveBeenCalledExactlyOnceWith('novastarSourceChanged');
    const response = await fetch(url);
    expect(response.headers.has('x-novastar-status')).toBe(false);
    expect(await response.json()).toEqual([usb, t60]);
  });
});

it('neither drops USB on a failed network read nor accepts a stale master list', async () => {
  await withFollower(async (url, upstream, announce) => {
    const pending = Promise.withResolvers<express.Response>();
    upstream.get('/api/novastar', (_req, res) => pending.resolve(res));
    announce();
    const list = fetch(url);
    const res = await pending.promise;
    browser.emit('down', service);
    res.json([t60]);
    expect(await (await list).json()).toEqual([usb]);
  });
});

it('reports a lost HTTP response once without starting an election loop or dropping USB', async () => {
  await withFollower(async (url, upstream, announce) => {
    upstream.get('/api/novastar', req => req.socket.destroy());
    announce();
    const response = await fetch(url);
    expect(response.headers.get('x-novastar-status')).toBe('unavailable');
    expect(await response.json()).toEqual([usb]);
    await vi.advanceTimersByTimeAsync(15000);
    expect(master.emit).toHaveBeenCalledExactlyOnceWith('novastarSourceChanged');
    expect(master.open).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
});
