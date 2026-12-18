import { EventEmitter } from 'node:events';
import { Socket } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';

import { findNetDevices, net } from '@novastar/net';
import { discoverTaurusPlayers, TaurusClient, type TaurusPlayerInfo } from '@novastar/taurus';

import { hasLicenseCapability } from '../src/licenseState';
import master from '../src/MasterBrowser';
import { macTaurusSerial } from '../src/localNovastarTransport';
import { openRndisSession, type RndisSession } from '../src/taurusRndis/session';

vi.mock('../src/localNovastarTransport', () => ({ macTaurusSerial: vi.fn() }));
vi.mock('../src/taurusRndis/session', () => ({ openRndisSession: vi.fn() }));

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

it('does not open USB without the Taurus capability', async () => {
  vi.mocked(macTaurusSerial).mockReturnValue('T1');
  vi.mocked(hasLicenseCapability).mockReturnValue(false);
  await startDiscovery();
  expect(openRndisSession).not.toHaveBeenCalled();
});

it('does not fall back to LAN for a pinned USB serial when the cable is absent', async () => {
  vi.mocked(macTaurusSerial).mockReturnValue('T1');
  vi.mocked(hasLicenseCapability).mockReturnValue(true);
  vi.mocked(openRndisSession).mockRejectedValue(new Error('not connected'));
  vi.mocked(discoverTaurusPlayers).mockResolvedValue([
    { address, sn: 'T1' },
    { address: '192.0.2.2', sn: 'T2' },
  ] as TaurusPlayerInfo[]);
  const connect = vi.spyOn(TaurusClient, 'connect');
  await startDiscovery();
  expect(connect).not.toHaveBeenCalled();
  expect(master.getDiscoveredTaurusSerials()).toEqual(['T2']);
});

it('keeps USB separate from coincident LAN addresses and removes it on unplug', async () => {
  vi.mocked(macTaurusSerial).mockReturnValue('T1');
  vi.mocked(hasLicenseCapability).mockReturnValue(true);
  vi.mocked(discoverTaurusPlayers).mockResolvedValue([
    { address: '192.0.2.3', sn: 'T1' },
  ] as TaurusPlayerInfo[]);
  const unplug = new AbortController();
  const client = {
    connection: { stream: new EventEmitter() },
    login: vi.fn().mockResolvedValue({ logined: true }),
    close: vi.fn(),
    getBrightness: async () => ({ ratio: 42 }),
    getEnvironmentBrightness: async () => 1,
    getVideoConfiguration: async () => ({}),
    getCurrentVideoSource: async () => 0,
  };
  const connect = vi.fn().mockResolvedValue(client);
  const session = {
    info: { address, sn: 'T1', tcpPort: 16606 },
    signal: unplug.signal,
    connect,
    close: vi.fn(),
  };
  vi.mocked(openRndisSession).mockResolvedValue(session as unknown as RndisSession);
  const lan = vi.spyOn(TaurusClient, 'connect');
  const { open, close } = await startDiscovery();
  await vi.advanceTimersByTimeAsync(1);
  await master.discover();
  expect(connect).toHaveBeenCalledOnce();
  expect(lan).not.toHaveBeenCalled();
  expect(openRndisSession).toHaveBeenCalledOnce();
  expect(master.getDiscoveredTaurusSerials()).toEqual(['T1']);
  expect(master.getTaurusUsbConnections([], {})).toEqual([{ serialNumber: 'T1', address }]);
  expect(open).toHaveBeenCalledWith(address);
  expect(close).not.toHaveBeenCalled();
  await expect(master.applyTaurusFirmware('taurus:T1', 'test.ncp', 0, [])).rejects.toThrow(
    'Ethernet',
  );
  await expect(master.inspectTaurusCalibration('taurus:T1', [])).rejects.toThrow('Ethernet');
  unplug.abort();
  expect(client.close).toHaveBeenCalledOnce();
  expect(master.getTaurusUsbConnections([], {})).toEqual([]);
  expect(master.getDiscoveredTaurusSerials()).toEqual([]);
});

it('matches a system RNDIS adapter against the actual TCP source and USB serial', async () => {
  vi.mocked(hasLicenseCapability).mockReturnValue(true);
  vi.mocked(discoverTaurusPlayers).mockResolvedValue([{ address, sn: 'T1' } as TaurusPlayerInfo]);
  const stream = new Socket();
  Object.defineProperty(stream, 'localAddress', { value: '192.0.2.10' });
  vi.spyOn(TaurusClient, 'connect').mockResolvedValue({
    connection: { stream },
    login: async () => ({ logined: true }),
    close: () => stream.destroy(),
    getBrightness: async () => ({ ratio: 42 }),
    getEnvironmentBrightness: async () => 1,
    getVideoConfiguration: async () => ({}),
    getCurrentVideoSource: async () => 0,
  } as unknown as TaurusClient);
  await startDiscovery();
  await vi.advanceTimersByTimeAsync(1);
  const adapter = { serialNumber: 't1', interfaceAlias: 'Ethernet 2' };
  const usb = (ip: string) => ({
    'Ethernet 2': [
      {
        address: ip,
        family: 'IPv4' as const,
        internal: false,
        netmask: '255.255.255.0',
        mac: 'aa:bb:cc:dd:ee:ff',
        cidr: ip + '/24',
      },
    ],
  });
  expect(master.getTaurusUsbConnections([adapter], usb('192.0.2.10'))).toEqual([
    { serialNumber: 'T1', address },
  ]);
  expect(master.getTaurusUsbConnections([adapter], usb('192.0.2.20'))).toEqual([]);
  expect(
    master.getTaurusUsbConnections([{ ...adapter, serialNumber: 'T2' }], usb('192.0.2.10')),
  ).toEqual([]);
});
