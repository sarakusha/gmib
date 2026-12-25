import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { compareMasterElectionPeers, parseMasterElectionPeer } from '../src/masterElection';
import type { ServiceOptions } from '../src/bonjour';

const first = '192.168.10.1';
const second = '192.168.20.1';
const third = '192.168.30.1';
let addresses: string[];
const responders: Responder[] = [];
const service = { name: 'local', type: 'novastar', port: 9002, txt: { role: 'candidate' } };

class Responder {
  readonly mdns = {};
  readonly destroy = vi.fn((done?: () => void) => done?.());
  readonly find = vi.fn(() =>
    Object.assign(new EventEmitter(), { stop: vi.fn(), update: vi.fn(), expire: vi.fn() }),
  );
  readonly packets: { type: string; data: string }[][] = [];
  readonly publish = vi.fn((options: ServiceOptions & { autoStart?: boolean }) => {
    const advertisement = Object.assign(new EventEmitter(), {
      txt: options.txt,
      records: () => addresses.map(data => ({ type: 'A', data })),
      activated: true,
      published: true,
      stop: vi.fn((done?: () => void) => done?.()),
      start: vi.fn(() => {
        this.packets.push(advertisement.records());
      }),
    });
    if (options.autoStart !== false) advertisement.start();
    return advertisement;
  });

  constructor(readonly options: { interface?: string }) {
    responders.push(this);
  }
}

const remote = (fqdn: string, priority: number) => ({
  fqdn,
  txt: { role: 'master', priority: String(priority), version: '5.8.5', identifier: fqdn },
  referer: { address: '192.168.10.2' },
});

let bonjour: typeof import('../src/bonjour').default;

beforeEach(async () => {
  vi.resetModules();
  responders.length = 0;
  addresses = [first, second];
  vi.doMock('electron', () => ({ app: new EventEmitter() }));
  vi.doMock('bonjour-service', () => ({ default: Responder }));
  vi.doMock('../src/bonjourInterface', async importOriginal => ({
    ...(await importOriginal<typeof import('../src/bonjourInterface')>()),
    getBonjourInterfaces: () => addresses,
  }));
  ({ default: bonjour } = await import('../src/bonjour'));
});

afterEach(() => bonjour.destroy());

it('elects from the newest announcement of each name, falling back only when that source leaves', () => {
  const browser = bonjour.find({ type: 'novastar' });
  const [a, b] = responders.map(responder => responder.find.mock.results[0].value);
  const down = vi.fn();
  const update = vi.fn();
  browser.on('down', down);
  browser.on('update', update);
  a.emit('up', remote('A', 1));
  b.emit('up', remote('A', 1));
  a.emit('up', remote('B', 2));
  a.emit('txt-update', remote('A', 9));
  b.emit('up', remote('B', 5));
  const peers = browser.services.map(item => parseMasterElectionPeer(item.txt));
  expect(peers.sort(compareMasterElectionPeers).map(peer => peer.priority)).toEqual([5, 9]);
  a.emit('down', remote('A', 9));
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining(remote('A', 1)));
  expect(down).not.toHaveBeenCalled();
  b.emit('down', remote('A', 1));
  expect(down).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(remote('A', 1)));
});

it('moves active and new publications and browsers together while reusing unchanged sockets', () => {
  const browser = bonjour.find({ type: 'novastar' });
  const publication = bonjour.publish(service);
  expect(responders.map(item => item.packets[0])).toEqual([
    [{ type: 'A', data: first }],
    [{ type: 'A', data: second }],
  ]);
  publication.updateTxt({ role: 'master' });
  const [a, b] = responders.map(responder => responder.find.mock.results[0].value);
  const old = responders[0].publish.mock.results[0].value;
  b.emit('up', remote('A', 1));
  a.emit('up', remote('A', 5));
  a.emit('up', remote('B', 2));
  const down = vi.fn(() => browser.services.map(item => item.txt.priority));
  browser.on('down', down);
  addresses = [second, third];
  const transports = bonjour.getDiscoveryTransports();
  expect(responders.map(item => item.options.interface)).toEqual([first, second, third]);
  expect(transports[0]).toBe(responders[1].mdns);
  expect(transports[1]).toBe(responders[2].mdns);
  expect(a.stop).toHaveBeenCalledOnce();
  expect(old.stop).toHaveBeenCalledTimes(2);
  expect(responders[0].destroy).toHaveBeenCalledOnce();
  expect(b.stop).not.toHaveBeenCalled();
  expect(down).toHaveReturnedWith(['1']);
  expect(responders[2].publish).toHaveBeenCalledWith(
    expect.objectContaining({ txt: { role: 'master' } }),
  );
  expect(responders[2].publish.mock.results[0].value.records()).toEqual([
    { type: 'A', data: third },
  ]);
  a.emit('up', remote('A', 10));
  expect(browser.services).toMatchObject([remote('A', 1)]);
  bonjour.find({ type: 'charon' });
  bonjour.publish(service);
  expect(responders.map(item => item.find.mock.calls.length)).toEqual([1, 2, 2]);
  expect(responders.map(item => item.publish.mock.calls.length)).toEqual([1, 2, 2]);
});

it('never revives a detached TXT restart, stopped browser or withdrawn publication', () => {
  addresses = [first];
  const publication = bonjour.publish(service);
  const browser = bonjour.find({ type: 'novastar' });
  const ad = responders[0].publish.mock.results[0].value;
  let finish!: () => void;
  ad.stop.mockImplementationOnce((done?: () => void) => {
    finish = done!;
  });
  publication.updateTxt({ role: 'master' });
  addresses = [];
  browser.update();
  finish();
  expect(ad.start).toHaveBeenCalledOnce();
  expect(responders[1].options.interface).toBeUndefined();
  expect(responders[1].find).toHaveBeenCalledOnce();
  browser.stop();
  publication.stop();
  publication.updateTxt({ role: 'candidate' });
  addresses = [third];
  browser.update();
  bonjour.getDiscoveryTransports();
  expect(responders[2].find).not.toHaveBeenCalled();
  expect(responders[2].publish).not.toHaveBeenCalled();
  browser.start();
  publication.start();
  responders[2].find.mock.results[0].value.emit('up', remote('A', 1));
  expect(browser.services).toMatchObject([remote('A', 1)]);
  expect(responders[2].publish).toHaveBeenCalledWith(
    expect.objectContaining({ txt: { role: 'candidate' } }),
  );
  const done = vi.fn();
  bonjour.destroy(done);
  expect(done).toHaveBeenCalledOnce();
  expect(bonjour.getDiscoveryTransports()).toEqual([]);
  responders.forEach(responder => expect(responder.destroy).toHaveBeenCalledOnce());
});
