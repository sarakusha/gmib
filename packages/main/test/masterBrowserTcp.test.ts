import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';

import { findNetDevices, net } from '@novastar/net';
import { discoverTaurusPlayers, TaurusClient, type TaurusPlayerInfo } from '@novastar/taurus';

import { hasLicenseCapability } from '../src/licenseState';
import master from '../src/MasterBrowser';

vi.mock('../src/screen', () => ({ getScreens: async () => [] }));
vi.mock('../src/licenseState', () => ({
  hasLicenseCapability: vi.fn(() => false),
  requireLicenseCapability: vi.fn(),
}));
vi.mock('../src/localConfig', () => ({ default: { get: () => ({ T1: 'test' }) } }));
vi.mock('@novastar/net', async importOriginal => ({
  ...(await importOriginal<typeof import('@novastar/net')>()),
  findNetDevices: vi.fn(),
}));
vi.mock('@novastar/taurus', async importOriginal => ({
  ...(await importOriginal<typeof import('@novastar/taurus')>()),
  discoverTaurusPlayers: vi.fn(),
}));

const address = '192.0.2.1';
const path = address + ':5200';

async function startDiscovery() {
  vi.useFakeTimers();
  const connection = new EventEmitter();
  const session = { connection, close: vi.fn() } as unknown as ReturnType<typeof net.open>;
  const sessions: Record<string, typeof session> = {};
  vi.spyOn(net, 'sessions', 'get').mockReturnValue(sessions);
  const open = vi.spyOn(net, 'open').mockImplementation(() => {
    sessions[path] = session;
    connection.once('open', () => net.emit('open', path));
    return session;
  });
  const close = vi.spyOn(net, 'close').mockImplementation(() => {
    delete sessions[path];
    net.emit('close', path);
    return true;
  });
  vi.mocked(findNetDevices).mockResolvedValue([address]);
  vi.spyOn(master, 'reload').mockResolvedValue(undefined);
  vi.spyOn(master, 'openBroadcastDetector').mockImplementation(() => {});
  const added = vi.fn();
  const changed = vi.fn();
  master.on('add', added);
  master.on('change', changed);
  master.open();
  await master.discover();
  return { connection, open, close, added, changed };
}

afterEach(async () => {
  vi.useRealTimers();
  await master.close();
  master.removeAllListeners();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it('waits for TCP, reuses the pending session, and handles the open event once', async () => {
  const { connection, open, added, changed } = await startDiscovery();
  await vi.advanceTimersByTimeAsync(1500);
  expect(added).not.toHaveBeenCalled();
  await master.discover();
  expect(open).toHaveBeenCalledTimes(1);

  connection.emit('open');
  expect(added).toHaveBeenCalledExactlyOnceWith({
    path,
    isBusy: false,
    connected: true,
    mappingEnabled: null,
    configurationId: expect.any(String),
  });
  expect(changed).not.toHaveBeenCalled();
  expect(master.reload).toHaveBeenCalledExactlyOnceWith(path, true);
});

it('does not announce a refused connection and retries on the next discovery', async () => {
  const { open, close, added } = await startDiscovery();
  close(path);
  await vi.advanceTimersByTimeAsync(1500);
  expect(added).not.toHaveBeenCalled();
  await master.discover();
  expect(open).toHaveBeenCalledTimes(2);
});

it('closes a pending TCP socket when discovery stops', async () => {
  const { close, added } = await startDiscovery();
  vi.useRealTimers();
  await master.close();
  expect(close).toHaveBeenCalledWith(path);
  expect(added).not.toHaveBeenCalled();
});

it('skips TCP for local USB requests and stops polling and listening when yielding', async () => {
  const { connection, close, added, changed } = await startDiscovery();
  connection.emit('open');
  const removed = vi.fn();
  master.on('remove', removed);
  const read = vi.spyOn(master, 'getNovastar');
  await master.discoverSerial();
  expect(await master.getLocalSerials()).toEqual([]);
  expect(findNetDevices).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();

  const closing = master.closeNetwork();
  await vi.advanceTimersByTimeAsync(1);
  await closing;
  expect(close).toHaveBeenCalledExactlyOnceWith(path);
  expect(removed).toHaveBeenCalledExactlyOnceWith(path);
  expect(await master.getAll()).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
  net.emit('open', path);
  net.emit('disconnect', path);
  net.emit('close', path);
  expect(added).toHaveBeenCalledOnce();
  expect(changed).not.toHaveBeenCalled();
  expect(removed).toHaveBeenCalledOnce();
});

it('discards late network discovery after an immediate reopen', async () => {
  const { open } = await startDiscovery();
  const late = Promise.withResolvers<string[]>();
  vi.mocked(findNetDevices).mockReturnValueOnce(late.promise).mockResolvedValue([]);
  const previous = master.discover();
  await vi.advanceTimersByTimeAsync(0);
  const closing = master.closeNetwork();
  master.open();
  await vi.advanceTimersByTimeAsync(1);
  await closing;
  late.resolve([address]);
  await previous;
  expect(findNetDevices).toHaveBeenCalledTimes(3);
  expect(open).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(1);
});

it('closes a delayed TCP reconnect if the network is still stopped', async () => {
  const { connection, close, added } = await startDiscovery();
  Object.assign(connection, { stream: { destroyed: true } });
  close.mockReturnValueOnce(true);
  const closing = master.closeNetwork();
  await vi.advanceTimersByTimeAsync(1);
  await closing;
  expect(close).toHaveBeenCalledOnce();
  connection.emit('open');
  expect(close).toHaveBeenCalledTimes(2);
  expect(added).not.toHaveBeenCalled();
});

it('closes a Taurus session during login and ignores its late success', async () => {
  vi.mocked(hasLicenseCapability).mockReturnValue(true);
  vi.mocked(discoverTaurusPlayers).mockResolvedValue([{ address, sn: 'T1' } as TaurusPlayerInfo]);
  const login = Promise.withResolvers<{ logined: boolean }>();
  const client = { login: vi.fn(() => login.promise), close: vi.fn() };
  vi.spyOn(TaurusClient, 'connect').mockResolvedValue(client as unknown as TaurusClient);
  const { changed } = await startDiscovery();
  expect(client.login).toHaveBeenCalledOnce();
  expect(await master.getLocalSerials()).toEqual([]);
  expect(master.getDiscoveredTaurusSerials()).toEqual(['T1']);
  const removed = vi.fn();
  master.on('remove', removed);
  changed.mockClear();
  const closing = master.closeNetwork();
  expect(client.close).toHaveBeenCalledOnce();
  login.resolve({ logined: true });
  await vi.advanceTimersByTimeAsync(1);
  await closing;
  expect(changed).not.toHaveBeenCalled();
  expect(removed).toHaveBeenCalledExactlyOnceWith('taurus:T1');
  expect(master.getDiscoveredTaurusSerials()).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});
