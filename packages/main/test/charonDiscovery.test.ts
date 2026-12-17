import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NibusService } from '@nibus/service';
import type * as mdns from '../src/mdns';

const mock = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events');
  const transport = () => Object.assign(new EventEmitter(), { query: vi.fn() });
  return {
    app: new EventEmitter(),
    server: Object.assign(new EventEmitter(), {
      ports: {},
      send: vi.fn().mockResolvedValue(undefined),
    }),
    transports: [transport(), transport()],
    syncCharonGateways: vi.fn<NibusService['syncCharonGateways']>(),
    hostsChanged: vi.fn(() => vi.fn()),
    master: { registerGmibAddresses: vi.fn(), unregisterGmibAddresses: vi.fn() },
    send: vi.fn(),
  };
});

vi.mock('electron', () => ({ app: mock.app }));
vi.mock('../src/bonjour', () => ({ default: { getDiscoveryTransports: () => mock.transports } }));
vi.mock('../src/localConfig', () => ({ default: { onDidChange: mock.hostsChanged } }));
vi.mock('../src/MasterBrowser', () => ({ default: mock.master }));
vi.mock('../src/mainWindow', () => ({
  getMainWindow: () => ({ webContents: { send: mock.send } }),
  waitWebContents: async () => {},
}));

const service = '_nibus._tcp.local';
const name = `Bridge.${service}`;
const host = 'bridge.local';
const ip = '192.0.2.42';
const ptr = { name: service, type: 'PTR', data: name, ttl: 120 };
const srv = { name, type: 'SRV', data: { target: host, port: 9761 }, ttl: 120 };
const txt = { name, type: 'TXT', data: [Buffer.from('Platform=CHaron')], ttl: 120 };
const a = { name: host, type: 'A', data: ip, ttl: 120 };
const announce = (index: number, answers: unknown[], additionals: unknown[] = []) =>
  mock.transports[index].emit('response', { answers, additionals }, { address: ip });
const serviceMock = {
  server: mock.server,
  syncCharonGateways: mock.syncCharonGateways,
} as unknown as NibusService;

let discovery: typeof mdns;
let detach: (() => void) | undefined;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.clearAllMocks();
  mock.server.ports = {};
  discovery = await import('../src/mdns');
  mock.app.emit('ready');
  await Promise.resolve();
});

afterEach(() => {
  detach?.();
  detach = undefined;
  mock.app.emit('will-quit');
  vi.useRealTimers();
});

it('polls once per interface at startup, every 30 seconds and on the existing reload command', () => {
  detach = discovery.bindNibusDiscovery(serviceMock);
  for (const transport of mock.transports) {
    expect(transport.query.mock.calls).toEqual([[[{ name: service, type: 'PTR' }]]]);
  }
  vi.advanceTimersByTime(29_999);
  mock.transports.forEach(t => expect(t.query).toHaveBeenCalledOnce());
  mock.server.emit('client:reloadDevices');
  mock.transports.forEach(t => expect(t.query).toHaveBeenCalledTimes(2));
  vi.advanceTimersByTime(1);
  mock.transports.forEach(t => expect(t.query).toHaveBeenCalledTimes(3));
  detach();
  detach = undefined;
  mock.server.emit('client:reloadDevices');
  mock.app.emit('will-quit');
  vi.advanceTimersByTime(30_000);
  mock.transports.forEach(t => {
    expect(t.query).toHaveBeenCalledTimes(3);
    expect(t.listenerCount('response')).toBe(0);
  });
});

it('replays only open NovaStar serial ports to the requesting NiBUS session on reload', () => {
  const serial = {
    portInfo: { path: 'COM4' },
    description: { category: 'novastar', foreign: true },
  };
  const socket = {};
  const { server } = mock;
  server.ports = {
    COM4: { toJSON: () => serial },
    COM5: { toJSON: () => ({ description: { category: 'minihost' } }) },
    gateway: { toJSON: () => ({ description: { category: 'charon' } }) },
  };
  detach = discovery.bindNibusDiscovery(serviceMock);
  server.emit('client:reloadDevices', socket);
  expect(server.send.mock.calls).toEqual([[socket, 'add', serial]]);
  detach();
  detach = undefined;
  server.emit('client:reloadDevices', socket);
  expect(server.send).toHaveBeenCalledOnce();
});

it('passes announcements seen before service startup and standalone DHCP updates to NiBUS immediately', () => {
  announce(0, [a]);
  announce(0, [txt, ptr], [srv]);
  detach = discovery.bindNibusDiscovery(serviceMock);
  const sync = mock.syncCharonGateways;
  expect(sync).toHaveBeenLastCalledWith([expect.objectContaining({ addresses: [ip], port: 9761 })]);
  expect(sync.mock.lastCall?.[0][0]).not.toHaveProperty('announced');
  expect(discovery.getRemoteHosts()).toEqual([]);
  expect(mock.master.registerGmibAddresses).not.toHaveBeenCalled();
  expect(mock.send).not.toHaveBeenCalled();
  const next = { ...a, name: 'BRIDGE.local.', data: '192.0.2.55' };
  announce(0, [], [next]);
  expect(sync).toHaveBeenLastCalledWith([
    expect.objectContaining({
      addresses: [next.data],
      referer: { address: next.data },
    }),
  ]);
  expect(sync.mock.lastCall?.[0][0]).not.toHaveProperty('announced');
  announce(0, [next]);
  expect(sync).toHaveBeenCalledTimes(2);
  announce(0, [{ ...next, ttl: 0 }]);
  expect(sync).toHaveBeenLastCalledWith([]);
  expect(mock.transports[0].query).toHaveBeenCalledOnce();
});

it('marks only Charon instances announced in each reply, including unchanged PTR, SRV and TXT records', () => {
  detach = discovery.bindNibusDiscovery(serviceMock);
  const second = `Other.${service}`;
  const office = `Office.${service}`;
  const officePtr = { ...ptr, data: office };
  announce(0, [
    ptr,
    srv,
    txt,
    a,
    { ...ptr, data: second },
    { ...srv, name: second, data: { target: 'other.local', port: 9761 } },
    { ...txt, name: second },
    { ...a, name: 'other.local', data: '192.0.2.43' },
    officePtr,
    { ...srv, name: office, data: { target: host, port: 9001 } },
    { ...txt, name: office, data: ['platform=linux'] },
  ]);
  const sync = mock.syncCharonGateways;
  const flags = () =>
    sync.mock.lastCall?.[0].map(({ fqdn, announced }: { fqdn: string; announced?: boolean }) => [
      fqdn,
      announced,
    ]);
  expect(flags()).toEqual([
    [name.toLowerCase(), true],
    [second.toLowerCase(), true],
    [office.toLowerCase(), undefined],
  ]);
  sync.mockClear();
  for (const record of [ptr, srv, txt]) {
    announce(0, [officePtr], [record]);
    expect(flags()).toEqual([
      [name.toLowerCase(), true],
      [second.toLowerCase(), undefined],
      [office.toLowerCase(), undefined],
    ]);
  }
  expect(sync).toHaveBeenCalledTimes(3);
  announce(0, [officePtr, a, { ...ptr, data: `Unknown.${service}` }]);
  announce(1, [ptr]);
  vi.advanceTimersByTime(30_000);
  expect(sync).toHaveBeenCalledTimes(3);
  expect(mock.send).toHaveBeenCalledOnce();
  announce(0, [{ ...txt, ttl: 0 }]);
  expect(flags()).toEqual([
    [second.toLowerCase(), undefined],
    [office.toLowerCase(), undefined],
  ]);
});

it('keeps GMIB hosts and Charon separate on reclassification and goodbye', () => {
  detach = discovery.bindNibusDiscovery(serviceMock);
  announce(0, [
    ptr,
    a,
    { ...srv, data: { target: host, port: 9001 } },
    { ...txt, data: ['platform=linux', 'original=Office', 'osVersion=4.2'] },
  ]);
  expect(discovery.getRemoteHosts()).toMatchObject([
    { address: ip, name: 'Office', port: 9001, osVersion: '4.2' },
  ]);
  announce(0, [srv, txt]);
  expect(discovery.getRemoteHosts()).toEqual([]);
  expect(mock.send).toHaveBeenLastCalledWith(
    'serviceDown',
    expect.objectContaining({ port: 9001 }),
  );
  expect(mock.master.unregisterGmibAddresses).toHaveBeenCalledWith(name.toLowerCase());
  announce(0, [{ ...ptr, ttl: 0 }]);
  expect(mock.syncCharonGateways).toHaveBeenLastCalledWith([]);
  expect(mock.send).toHaveBeenCalledTimes(2);
});

it('keeps duplicate services until the last interface loses them and expires stale records', () => {
  detach = discovery.bindNibusDiscovery(serviceMock);
  announce(0, [ptr, srv, txt, a]);
  announce(1, [ptr, srv, txt, { ...a, ttl: 25 }]);
  expect(mock.syncCharonGateways).toHaveBeenCalledTimes(3);
  announce(0, [{ ...ptr, ttl: 0 }]);
  expect(mock.syncCharonGateways).toHaveBeenCalledTimes(3);
  vi.advanceTimersByTime(30_000);
  expect(mock.syncCharonGateways).toHaveBeenLastCalledWith([]);
  expect(mock.transports[1].query).toHaveBeenLastCalledWith([
    { name: service, type: 'PTR' },
    { name: host, type: 'A' },
  ]);
});

it('prefers a changed address over an unchanged copy on another interface', () => {
  detach = discovery.bindNibusDiscovery(serviceMock);
  announce(0, [ptr, srv, txt, a]);
  announce(1, [ptr, srv, txt, a]);
  const next = '192.0.2.43';
  announce(0, [{ ...a, data: next }]);
  const calls = mock.syncCharonGateways.mock.calls.length;
  announce(1, [ptr, srv, txt, a]);
  vi.advanceTimersByTime(30_000);
  expect(mock.syncCharonGateways).toHaveBeenCalledTimes(calls);
  expect(mock.syncCharonGateways).toHaveBeenLastCalledWith([
    expect.objectContaining({ addresses: [next] }),
  ]);
});

it('does not resurrect a withdrawn address on an SRV refresh', () => {
  detach = discovery.bindNibusDiscovery(serviceMock);
  announce(0, [ptr, srv, txt, a]);
  announce(0, [{ ...a, ttl: 0 }]);
  announce(0, [srv]);
  expect(mock.syncCharonGateways).toHaveBeenLastCalledWith([]);
});

it('removes the previous GMIB address from the renderer before publishing a new one', () => {
  announce(0, [
    ptr,
    { ...srv, data: { target: host, port: 9001 } },
    { ...txt, data: ['platform=linux'] },
    a,
  ]);
  const next = '192.0.2.43';
  announce(0, [{ ...a, data: next }]);
  expect(mock.send.mock.calls).toEqual([
    ['serviceUp', expect.objectContaining({ address: ip })],
    ['serviceDown', expect.objectContaining({ address: ip })],
    ['serviceUp', expect.objectContaining({ address: next })],
  ]);
});

it('rebinds the shared search after the local network changes', () => {
  detach = discovery.bindNibusDiscovery(serviceMock);
  const old = mock.transports[0];
  const replacement = Object.assign(new EventEmitter(), { query: vi.fn() });
  announce(0, [ptr, srv, txt, a]);
  mock.transports[0] = replacement;
  try {
    mock.server.emit('client:reloadDevices');
    expect(old.listenerCount('response')).toBe(0);
    expect(mock.syncCharonGateways).toHaveBeenLastCalledWith([]);
    expect(replacement.query).toHaveBeenCalledOnce();
    announce(0, [ptr, srv, txt, a]);
    expect(mock.syncCharonGateways).toHaveBeenLastCalledWith([
      expect.objectContaining({ addresses: [ip] }),
    ]);
  } finally {
    mock.transports[0] = old;
  }
});
