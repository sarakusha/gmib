import { EventEmitter } from 'node:events';
import { Registry } from 'bonjour-service/dist/lib/registry';
import type { ServiceRecord } from 'bonjour-service/dist/lib/service';
import { describe, expect, it, vi } from 'vitest';

import { type TxtAdvertisement, updateAdvertisementTxt } from '../src/bonjourAdvertisement';

const createAdvertisement = (active: boolean): TxtAdvertisement => ({
  activated: active,
  published: active,
  txt: { role: 'master' },
  start: vi.fn(),
  stop: vi.fn(callback => callback?.()),
});

describe('Bonjour advertisement TXT updates', () => {
  it('registers only prepared records and cannot revive an earlier TXT packet on restart', () => {
    vi.useFakeTimers();
    try {
      const respond = vi.fn<(records: ServiceRecord[], done: () => void) => void>();
      const server = { mdns: { respond }, register: vi.fn(), unregister: vi.fn() };
      const registry = new Registry(server as unknown as ConstructorParameters<typeof Registry>[0]);
      const service = registry.publish({
        name: 'GMIB',
        type: 'novastar',
        port: 9002,
        probe: false,
        autoStart: false,
      });
      expect(server.register).not.toHaveBeenCalled();
      let address = '192.0.2.1';
      service.records = () => [{ name: 'GMIB', type: 'A', data: address, ttl: 120 }];
      service.start();
      expect(respond.mock.calls[0][0][0].data).toBe(address);
      respond.mock.calls[0][1]();
      address = '192.0.2.2';
      updateAdvertisementTxt(service, { priority: '9' });
      expect(respond.mock.calls[1][0][0]).toMatchObject({ data: '192.0.2.1', ttl: 0 });
      respond.mock.calls[1][1]();
      expect(respond.mock.calls[2][0][0].data).toBe(address);
      vi.advanceTimersByTime(3100);
      expect(respond).toHaveBeenCalledTimes(3);
      service.stop();
      respond.mock.calls[2][1]();
      expect(service.activated).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('removes pending probe listeners when a service is stopped before publication', () => {
    vi.useFakeTimers();
    try {
      const mdns = Object.assign(new EventEmitter(), { query: vi.fn(), respond: vi.fn() });
      const server = { mdns, register: vi.fn(), unregister: vi.fn() };
      const registry = new Registry(server as unknown as ConstructorParameters<typeof Registry>[0]);
      const service = registry.publish({ name: 'GMIB', type: 'novastar', port: 9002 });
      expect(mdns.listenerCount('response')).toBe(1);
      service.stop();
      vi.advanceTimersByTime(500);
      expect(mdns.listenerCount('response')).toBe(0);
      expect(mdns.query).not.toHaveBeenCalled();
      expect(server.register).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sets TXT before restarting an active advertisement', () => {
    const advertisement = createAdvertisement(true);
    const stop = vi.mocked(advertisement.stop);
    stop.mockImplementation(callback => {
      expect(advertisement.txt).toEqual({ role: 'candidate' });
      callback?.();
    });

    updateAdvertisementTxt(advertisement, { role: 'candidate' });

    expect(advertisement.stop).toHaveBeenCalledOnce();
    expect(advertisement.start).toHaveBeenCalledOnce();
  });

  it('does not republish a withdrawn master after the asynchronous TXT restart', () => {
    const advertisement = createAdvertisement(true);
    let stopped = false;
    let finish!: () => void;
    vi.mocked(advertisement.stop).mockImplementation(callback => {
      finish = callback;
    });
    updateAdvertisementTxt(advertisement, { priority: '50' }, () => !stopped);
    stopped = true;
    finish();
    expect(advertisement.start).not.toHaveBeenCalled();
  });

  it('updates an inactive advertisement without starting it', () => {
    const advertisement = createAdvertisement(false);

    updateAdvertisementTxt(advertisement, { role: 'candidate' });

    expect(advertisement.txt).toEqual({ role: 'candidate' });
    expect(advertisement.stop).not.toHaveBeenCalled();
    expect(advertisement.start).not.toHaveBeenCalled();
  });
});
