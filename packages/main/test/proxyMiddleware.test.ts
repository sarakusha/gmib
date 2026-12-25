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
const advertisement = {
  updateTxt: vi.fn(),
  start: vi.fn(),
  stop: vi.fn((done: () => void) => done()),
};
const publish = vi.fn(() => advertisement);
let localTransport = false;
let disableNet = false;
let priority = 0;
const configListeners = new Map<string, () => void>();
const changePriority = (value: number) => {
  priority = value;
  configListeners.get('novastarMasterPriority')!();
};
const createProxy = vi.fn((options: Options) => createProxyMiddleware(options));
const master = {
  rank: 0.1,
  emit: vi.fn(),
  discoverSerial: vi.fn(async () => {}),
  getLocalSerials: vi.fn(async () => [usb]),
  closeNetwork: vi.fn(),
  registerGmibAddresses: vi.fn(),
  unregisterGmibAddresses: vi.fn(),
  open: vi.fn(() => true),
  discover: vi.fn(async () => {}),
  close: vi.fn(),
  charon: { setLocalMaster: vi.fn() },
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.resetModules();
  vi.stubEnv('VITE_APP_VERSION', '5.8.2');
  priority = 0;
  localTransport = false;
  disableNet = false;
  configListeners.clear();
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
  vi.doMock('../src/localNovastarTransport', () => ({
    hasLocalNovastarTransport: () => localTransport,
  }));
  vi.doMock('../src/config', () => ({
    default: {
      get: (name: string) =>
        name === 'novastarMasterPriority' ? priority : name === 'disableNet' && disableNet,
      onDidChange: (name: string, listener: () => void) => configListeners.set(name, listener),
    },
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
  vi.unstubAllEnvs();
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
  // One snapshot for the original master, one to detach its socket, one after promotion.
  expect(master.emit.mock.calls).toEqual(Array(3).fill(['novastarSourceChanged']));
});

const remotePeer = (value: number, version = '5.8.2', role = 'master') => ({
  ...service,
  txt: { ...service.txt, role, version, priority: String(value) },
});

const restartProxy = async () => {
  app.emit('before-quit');
  app.removeAllListeners();
  ipc.removeAllListeners();
  browser.removeAllListeners();
  vi.resetModules();
  await import('../src/proxyMiddleware');
};

it('resumes proxying after link-local removal without closing serial USB ports', async () => {
  const remote = remotePeer(50);
  browser.services = [remote];
  browser.emit('up', remote);
  localTransport = true;
  await vi.advanceTimersByTimeAsync(5000);
  expect(master.open).toHaveBeenCalledOnce();
  browser.emit('update', remote);
  expect(createProxy).toHaveBeenCalledOnce();
  localTransport = false;
  await vi.advanceTimersByTimeAsync(5000);
  expect(master.closeNetwork).toHaveBeenCalledOnce();
  expect(master.close).not.toHaveBeenCalled();
  expect(createProxy).toHaveBeenCalledTimes(2);
  expect(publish).not.toHaveBeenCalled();
});

it('elects with the current priority and expires stale peers before resuming the network', async () => {
  localTransport = true;
  await vi.advanceTimersByTimeAsync(5000);
  changePriority(70);
  browser.services = [remotePeer(100), remotePeer(50)];
  browser.update.mockImplementationOnce(() => {
    browser.services = [remotePeer(50)];
  });
  localTransport = false;
  await vi.advanceTimersByTimeAsync(8100);
  expect(createProxy).not.toHaveBeenCalled();
  expect(master.open).toHaveBeenCalledTimes(2);
  expect(advertisement.updateTxt).toHaveBeenLastCalledWith(
    expect.objectContaining({ role: 'master', priority: '70' }),
  );
});

it.each(['return', 'quit'])('serializes a slow transport handoff on cable %s', async action => {
  localTransport = true;
  await restartProxy();
  const closed = Promise.withResolvers<void>();
  master.closeNetwork.mockReturnValueOnce(closed.promise);
  localTransport = false;
  await vi.advanceTimersByTimeAsync(11000);
  browser.services = [remotePeer(100)];
  browser.emit('up', browser.services[0]);
  expect(master.closeNetwork).toHaveBeenCalledOnce();
  if (action === 'quit') app.emit('before-quit');
  else localTransport = true;
  closed.resolve();
  await vi.advanceTimersByTimeAsync(5100);
  expect(createProxy).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
  expect(master.open).toHaveBeenCalledTimes(action === 'quit' ? 1 : 2);
});

it('retries a rejected network close without overlapping the next election', async () => {
  localTransport = true;
  await restartProxy();
  master.closeNetwork.mockRejectedValueOnce(new Error('close failed'));
  localTransport = false;
  await vi.advanceTimersByTimeAsync(5000);
  expect(publish).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(8100);
  expect(master.closeNetwork).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenCalledOnce();
  expect(master.open).toHaveBeenCalledTimes(2);
});

it('keeps network discovery disabled after a local startup and unplug', async () => {
  disableNet = true;
  localTransport = true;
  await restartProxy();
  browser.services = [remotePeer(100)];
  localTransport = false;
  await vi.advanceTimersByTimeAsync(11000);
  expect(master.closeNetwork).toHaveBeenCalledOnce();
  expect(master.open).toHaveBeenCalledOnce();
  expect(createProxy).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

it('preempts an already visible backup on startup, including a newer backup version', async () => {
  // Reload the module with a persisted preference before the first mDNS answer.
  priority = 100;
  await restartProxy();
  const backup = remotePeer(50, '5.9.0');
  browser.services = [backup];
  browser.emit('up', backup);
  await vi.advanceTimersByTimeAsync(2000);
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({
      txt: expect.objectContaining({ role: 'candidate', priority: '100', rank: '-1' }),
    }),
  );
  expect(master.open).not.toHaveBeenCalled();
  browser.emit('update', backup);
  await vi.advanceTimersByTimeAsync(1100);
  expect(master.open).toHaveBeenCalledOnce();
  expect(advertisement.updateTxt).toHaveBeenCalledWith(
    expect.objectContaining({ role: 'master', priority: '100' }),
  );
  expect(createProxy).not.toHaveBeenCalled();
});

it('keeps an equal master, takes over on a priority increase and yields when the primary returns', async () => {
  const backup = remotePeer(50);
  browser.services = [backup];
  browser.emit('up', backup);
  changePriority(50);
  await vi.advanceTimersByTimeAsync(8100);
  expect(createProxy).toHaveBeenCalledOnce();
  expect(publish).not.toHaveBeenCalled();
  changePriority(100);
  await vi.advanceTimersByTimeAsync(3100);
  expect(master.open).toHaveBeenCalledOnce();
  expect(master.charon.setLocalMaster).toHaveBeenLastCalledWith(true);
  changePriority(50);
  expect(advertisement.updateTxt).toHaveBeenLastCalledWith(
    expect.objectContaining({ role: 'master', priority: '50' }),
  );
  const primary = remotePeer(100, '5.8.2', 'candidate');
  browser.services = [primary];
  browser.emit('up', primary);
  expect(master.closeNetwork).not.toHaveBeenCalled();
  const promoted = remotePeer(100);
  browser.services = [promoted];
  browser.emit('update', promoted);
  expect(master.closeNetwork).toHaveBeenCalledOnce();
  expect(master.close).not.toHaveBeenCalled();
  expect(master.charon.setLocalMaster).toHaveBeenLastCalledWith(false);
  expect(createProxy).toHaveBeenCalledTimes(2);
  browser.services = [];
  browser.emit('down', promoted);
  await vi.advanceTimersByTimeAsync(3100);
  expect(master.open).toHaveBeenCalledTimes(2);
  expect(advertisement.start).toHaveBeenCalledOnce();
});

it('reconsiders a running master when only its advertised priority decreases', async () => {
  const primary = remotePeer(100);
  browser.services = [primary];
  browser.emit('up', primary);
  changePriority(50);
  const lowered = remotePeer(0);
  browser.services = [lowered];
  browser.emit('update', lowered);
  await vi.advanceTimersByTimeAsync(3200);
  expect(master.open).toHaveBeenCalledOnce();
});

it('does not promote over a stronger candidate while a lower-priority master is still visible', async () => {
  const current = remotePeer(0);
  const candidate = {
    ...remotePeer(100, '5.8.2', 'candidate'),
    fqdn: 'primary.local',
    addresses: ['192.168.23.14'],
  };
  browser.services = [current, candidate];
  changePriority(50);
  browser.emit('up', current);
  browser.emit('up', candidate);
  await vi.advanceTimersByTimeAsync(3100);
  expect(master.open).not.toHaveBeenCalled();
  const promoted = { ...candidate, txt: { ...candidate.txt, role: 'master' } };
  browser.services = [current, promoted];
  browser.emit('update', promoted);
  browser.emit('update', current);
  expect(createProxy).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      target: 'http://192.168.23.14:9002/api/novastar',
    }),
  );
});

it('does not wait for mDNS expiry when the preferred candidate fails to promote', async () => {
  const lower = remotePeer(0);
  const stale = { ...remotePeer(100, '5.8.2', 'candidate'), fqdn: 'stale.local' };
  browser.services = [lower, stale];
  changePriority(50);
  await vi.advanceTimersByTimeAsync(3100);
  expect(master.open).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(3100);
  expect(master.open).toHaveBeenCalledOnce();
  expect(master.charon.setLocalMaster).toHaveBeenLastCalledWith(true);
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

it('keeps USB usable and rejects network writes during handoff without replaying them', async () => {
  localTransport = true;
  await restartProxy();
  await withFollower(async (url, upstream) => {
    const forwarded = vi.fn();
    upstream.put('/api/novastar/brightness', (req, res) => {
      forwarded(req.body);
      res.sendStatus(204);
    });
    const closed = Promise.withResolvers<void>();
    master.closeNetwork.mockReturnValueOnce(closed.promise);
    localTransport = false;
    await vi.advanceTimersByTimeAsync(5000);
    const put = (path: string) =>
      fetch(url + '/brightness', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
        signal: AbortSignal.timeout(2500),
      });
    expect(await (await put('/COM4')).text()).toBe('local');
    expect((await put('192.168.10.5')).status).toBe(503);
    browser.services = [
      { ...remotePeer(50), port: Number(new URL(url).port), addresses: ['127.0.0.1'] },
    ];
    closed.resolve();
    await vi.advanceTimersByTimeAsync(5100);
    expect((await put('192.168.10.6')).status).toBe(204);
    expect(forwarded).toHaveBeenCalledExactlyOnceWith({ path: '192.168.10.6' });
  });
});

it('labels the local host only after promotion and drops that label on handover', async () => {
  await withFollower(async (url, upstream) => {
    upstream.get('/api/novastar', (_req, res) => res.json([t60]));
    expect((await fetch(url)).headers.get('x-novastar-status')).toBeNull();
    await vi.advanceTimersByTimeAsync(8100);
    const elected = await fetch(url);
    expect(elected.headers.get('x-novastar-status')).toBe('master');
    expect(elected.headers.get('cache-control')).toBe('no-store');
    const remote = {
      ...remotePeer(100),
      addresses: ['127.0.0.1'],
      port: Number(new URL(url).port),
    };
    browser.services = [remote];
    browser.emit('up', remote);
    const list = await fetch(url);
    expect(list.headers.get('x-from')).toBe(new URL(url).host);
    expect(list.headers.get('x-novastar-status')).toBeNull();
    expect(await list.json()).toEqual([usb, t60]);
  });
});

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

it('keeps the master login status fresh even when the device list is unchanged', async () => {
  await withFollower(async (url, upstream, announce) => {
    upstream.get('/api/novastar', (req, res) => {
      if (req.headers['x-ni-signature']) res.json([]);
      else res.sendStatus(401);
    });
    announce();
    const before = await fetch(url);
    ipc.emit('setRemoteSecret', {}, 'remote', 0x1234n);
    const after = await fetch(url);

    expect(before.headers.get('x-novastar-status')).toBe('auth');
    expect(after.headers.get('x-novastar-status')).toBeNull();
    for (const response of [before, after]) {
      expect(await response.json()).toEqual([usb]);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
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
