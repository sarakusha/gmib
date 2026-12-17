import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const service = {
  fqdn: 'novastar-remote._novastar._tcp.local',
  referer: { address: '192.168.23.20' },
  addresses: ['192.168.20.43'],
  port: 9002,
  txt: { role: 'master', identifier: 'remote', rank: '1' },
};

const app = new EventEmitter();
const browser = Object.assign(new EventEmitter(), {
  services: [] as (typeof service)[],
  update: vi.fn(),
});
const publish = vi.fn(() => ({ updateTxt: vi.fn(), stop: (done: () => void) => done() }));
const createProxy = vi.fn(() => vi.fn());
const master = {
  rank: 0.1,
  registerGmibAddresses: vi.fn(),
  unregisterGmibAddresses: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
  charon: { setLocalMaster: vi.fn() },
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.clearAllMocks();
  browser.services = [];
  browser.update.mockReset();
  vi.doMock('electron', () => ({ app, ipcMain: new EventEmitter() }));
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
    waitWebContents: () => Promise.resolve({ send: vi.fn() }),
  }));
  vi.doMock('../src/relaunch', () => ({}));
  vi.doMock('../src/secret', () => ({ getOutgoingSecret: () => Promise.resolve() }));
  await import('../src/proxyMiddleware');
});

afterEach(() => {
  app.emit('before-quit');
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
});
