import { expect, it, vi } from 'vitest';

import type { RemoteService } from '../src/bonjour';
import { getRemoteHosts } from '../src/mdns';

const mock = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events');
  return {
    app: new EventEmitter(),
    browser: Object.assign(new EventEmitter(), {
      services: [] as RemoteService[],
      update: vi.fn(),
      stop: vi.fn(),
    }),
    master: { registerGmibAddresses: vi.fn(), unregisterGmibAddresses: vi.fn() },
    send: vi.fn(),
  };
});

vi.mock('electron', () => ({ app: mock.app }));
vi.mock('../src/bonjour', () => ({ default: { find: () => mock.browser } }));
vi.mock('../src/localConfig', () => ({ default: { onDidChange: vi.fn() } }));
vi.mock('../src/MasterBrowser', () => ({ default: mock.master }));
vi.mock('../src/mainWindow', () => ({
  getMainWindow: () => ({ webContents: { send: mock.send } }),
  waitWebContents: async () => {},
}));

it('keeps Charon out of the remote GMIB host list, including after reclassification', async () => {
  const address = '192.0.2.42';
  const gateway: RemoteService = {
    name: 'Bridge',
    host: 'bridge.local',
    fqdn: 'Bridge._nibus._tcp.local',
    type: 'nibus',
    protocol: 'tcp',
    subtypes: [],
    txt: { platform: 'CHaron' },
    rawTxt: Buffer.alloc(0),
    port: 9761,
    addresses: [address],
    referer: { address, family: 'IPv4', port: 5353, size: 0 },
  };
  const { app, browser, master, send } = mock;
  browser.services = [gateway];
  app.emit('ready');
  await Promise.resolve();
  try {
    expect(getRemoteHosts()).toEqual([]);
    expect(master.registerGmibAddresses).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();

    const host = { ...gateway, port: 9001, txt: { platform: 'linux' } };
    browser.services = [host];
    browser.emit('update', host);
    expect(getRemoteHosts()).toMatchObject([{ address, port: 9001 }]);
    browser.services = [gateway];
    browser.emit('update', gateway);
    expect(getRemoteHosts()).toEqual([]);
    expect(send).toHaveBeenLastCalledWith('serviceDown', expect.objectContaining({ port: 9001 }));
    expect(master.unregisterGmibAddresses).toHaveBeenCalledWith(gateway.fqdn);
    browser.services = [];
    browser.emit('down', gateway);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    app.emit('quit');
  }
});
