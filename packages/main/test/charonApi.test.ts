import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { expect, it, vi } from 'vitest';

import { mountCharonApi } from '../src/charonApi';
import { CharonMaster } from '../src/charonMaster';
import { createLicenseMutationGate } from '../src/licenseMutationGate';

it('applies manual changes atomically on the serving host and restores only remembered IPs', async () => {
  const app = express();
  app.use(express.json());
  const api = express.Router();
  api.use(createLicenseMutationGate(() => 'unlicensed'));
  const save = vi.fn();
  const master = new CharonMaster();
  const a = '192.0.2.10';
  const b = '192.0.2.11';
  mountCharonApi(api, master, [a], save);
  app.use('/api', api);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/charon';
    const put = (upsert: unknown[], remove: string[] = []) =>
      fetch(url, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ upsert, remove }),
      });
    expect(await (await fetch(url)).json()).toEqual({
      manual: [{ address: a, remember: true, status: 'waiting' }],
      discovered: [],
    });
    for (const address of [
      '127.0.0.1',
      '0.0.0.0',
      '192.0.2.1:9761',
      '192.0.2.256',
      '192.0.02.1',
      'host',
      '224.0.0.251',
    ]) {
      expect((await put([{ address, remember: true }], [a])).status).toBe(400);
    }
    const add = { address: b, remember: false };
    expect((await put([add, add])).status).toBe(400);
    expect((await put([add], [b])).status).toBe(400);
    expect((await put([{ address: b, remember: 'false' }])).status).toBe(400);
    expect((await put([add])).status).toBe(200);
    expect(save).not.toHaveBeenCalled();
    expect(master.list().manual.map(item => item.address)).toEqual([a, b]);
    expect(
      (
        await put([
          { address: b, remember: true },
          { address: a, remember: false },
        ])
      ).status,
    ).toBe(200);
    expect(save).toHaveBeenCalledExactlyOnceWith([b]);
    const restarted = new CharonMaster();
    mountCharonApi(express.Router(), restarted, save.mock.calls[0][0], save);
    expect(restarted.list().manual).toEqual([{ address: b, remember: true, status: 'waiting' }]);
    expect((await put([], [b])).status).toBe(200);
    expect(save).toHaveBeenLastCalledWith([]);
    expect(master.list().manual.map(item => item.address)).toEqual([a]);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
