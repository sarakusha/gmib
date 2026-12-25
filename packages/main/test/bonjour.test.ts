import { EventEmitter } from 'node:events';

import { Browser } from 'bonjour-service/dist/lib/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { compareMasterElectionPeers, parseMasterElectionPeer } from '../src/masterElection';
import type { default as Bonjour, ServiceOptions } from '../src/bonjour';
import type * as BonjourInterface from '../src/bonjourInterface';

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

  get browser() {
    const result = this.find.mock.results[0];
    if (result?.type !== 'return') throw new Error('Missing browser');
    return result.value;
  }

  get advertisement() {
    const result = this.publish.mock.results[0];
    if (result?.type !== 'return') throw new Error('Missing advertisement');
    return result.value;
  }

  constructor(readonly options: { interface?: string }) {
    responders.push(this);
  }
}

const remote = (fqdn: string, priority: number) => ({
  fqdn,
  txt: { role: 'master', priority: String(priority), version: '5.8.5', identifier: fqdn },
  referer: { address: '192.168.10.2' },
});

let bonjour: typeof Bonjour;

beforeEach(async () => {
  vi.resetModules();
  responders.length = 0;
  addresses = [first, second];
  vi.doMock('electron', () => ({ app: new EventEmitter() }));
  vi.doMock('bonjour-service', () => ({ default: Responder }));
  vi.doMock('../src/bonjourInterface', async importOriginal => ({
    ...(await importOriginal<typeof BonjourInterface>()),
    getBonjourInterfaces: () => addresses,
  }));
  ({ default: bonjour } = await import('../src/bonjour'));
});

afterEach(() => bonjour.destroy());

it('refreshes NovaStar addresses on a new mDNS answer with unchanged TXT and SRV', () => {
  const mdns = Object.assign(new EventEmitter(), { query: vi.fn() });
  const browser = new Browser(mdns, { type: 'novastar' });
  const updated = vi.fn();
  browser.on('srv-update', updated);
  const name = '_novastar._tcp.local';
  const fqdn = 'GMIB.' + name;
  const host = 'gmib.local';
  const announce = (...ips: string[]) => {
    const answers = [
      { type: 'PTR', name, data: fqdn },
      { type: 'SRV', name: fqdn, data: { target: host, port: 9002 } },
      { type: 'TXT', name: fqdn, data: [Buffer.from('identifier=remote')] },
      ...ips.map(data => ({ type: 'A', name: host, data })),
    ].map(record => ({ ...record, ttl: 120 }));
    mdns.emit('response', { answers, additionals: [] }, { address: '192.0.2.254' });
  };
  announce(first, second);
  announce(second, first);
  expect(updated).not.toHaveBeenCalled();
  announce(first, third);
  expect(browser.services[0].addresses).toEqual([first, third]);
  announce(third, third);
  announce(third);
  expect(updated).toHaveBeenCalledTimes(2);
  expect(new Set(browser.services[0].addresses)).toEqual(new Set([third]));
  browser.stop();
});

it('keeps only live IPv4 records for one master across interfaces with the latest election data', () => {
  const browser = bonjour.find({ type: 'novastar' });
  const [a, b] = responders.map(responder => responder.browser);
  const update = vi.fn();
  browser.on('update', update);
  const left = {
    ...remote('A', 1),
    host: 'a.local',
    port: 9002,
    addresses: [first, second, '::1'],
  };
  const right = { ...remote('A', 9), host: 'a.local', port: 9002, addresses: [second, third] };
  a.emit('up', left);
  b.emit('up', right);
  expect(browser.services).toMatchObject([{ ...right, addresses: [second, third, first] }]);
  expect(update).toHaveBeenLastCalledWith(browser.services[0]);
  a.emit('down', left);
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining(right));
  expect(browser.services).toMatchObject([right]);
  a.emit('up', left);
  b.emit('txt-update', right);
  addresses = [second];
  browser.update();
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining(right));
  expect(browser.services).toMatchObject([right]);
});

it.each([
  { host: 'other.local' },
  { port: 9003 },
  { txt: { identifier: 'other' } },
  { txt: { version: '5.9.0' } },
  { txt: { role: 'candidate' } },
])('does not borrow addresses from an incompatible announcement %j', difference => {
  const browser = bonjour.find({ type: 'novastar' });
  const [a, b] = responders.map(responder => responder.browser);
  const current = { ...remote('A', 9), host: 'a.local', port: 9002, addresses: [second] };
  a.emit('up', {
    ...current,
    ...difference,
    txt: { ...current.txt, ...('txt' in difference && difference.txt) },
    addresses: [first],
  });
  b.emit('up', current);
  expect(browser.services).toMatchObject([current]);
});

it('elects from the newest announcement of each name, falling back only when that source leaves', () => {
  const browser = bonjour.find({ type: 'novastar' });
  const [a, b] = responders.map(responder => responder.browser);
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
  const [a, b] = responders.map(responder => responder.browser);
  const old = responders[0].advertisement;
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
  expect(responders[2].advertisement.records()).toEqual([{ type: 'A', data: third }]);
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
  const ad = responders[0].advertisement;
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
  responders[2].browser.emit('up', remote('A', 1));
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
