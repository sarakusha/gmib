import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';

import { findNetDevices, net } from '@novastar/net';

import master from '../src/MasterBrowser';

vi.mock('../src/screen', () => ({ getScreens: async () => [] }));
vi.mock('../src/licenseState', () => ({ hasLicenseCapability: () => false }));
vi.mock('../src/localConfig', () => ({ default: {} }));
vi.mock('@novastar/net', async importOriginal => ({
  ...(await importOriginal<typeof import('@novastar/net')>()),
  findNetDevices: vi.fn(),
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
