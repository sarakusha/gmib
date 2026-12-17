import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';

import express from 'express';
import { decodeScreenConfig } from '@novastar/screen';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import master from '../src/MasterBrowser';
import api from '../src/novastarApi';

vi.mock('../src/screen', () => ({}));
vi.mock('../src/localConfig', () => ({ default: { get: vi.fn(), set: vi.fn() } }));
vi.mock('../src/licenseState', () => ({}));

const device = '192.0.2.1:5200';
const controller = {
  screens: [] as object[],
  WriteDisplayMode: vi.fn(),
  WriteGamma: vi.fn(),
  WriteRGBVBrightness: vi.fn(),
  WriteBrightness: vi.fn(),
  setMapping: vi.fn(),
  mappingEnabled: null as boolean | null,
  configurationId: 'connection-1',
  configurationBusy: false,
  get isBusy() {
    return this.configurationBusy;
  },
  devices: [] as object[],
  readTopology: vi.fn(),
  preflightOscfgRestore: vi.fn(),
  restoreOscfg: vi.fn(),
  session: { connection: { isConnected: true } },
};

describe('NovaStar screen writes over HTTP', () => {
  const app = express().use(express.json()).use(api);
  let server: ReturnType<typeof app.listen>;
  let url: string;

  beforeAll(async () => {
    // Replace just the hardware-backed controller, keeping the real router and MasterBrowser.
    const devices: Map<string, unknown> = master['novastarControls'];
    devices.set(device, controller);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/screens`;
  });

  afterAll(async () => {
    master['novastarControls'].delete(device);
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve())),
    );
  });

  beforeEach(() => {
    controller.screens = [];
    controller.devices = [];
    controller.mappingEnabled = null;
    controller.configurationId = 'connection-1';
    controller.session.connection.isConnected = true;
    vi.resetAllMocks();
  });

  const put = (operation: string, value: unknown, screen?: unknown) =>
    fetch(`${url}/${operation}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: device, value, screen }),
    });

  const mapping = (body: object) =>
    fetch(new URL('/mapping', url), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  const configuration = (operation: string, fields: object = {}) =>
    fetch(new URL(`/configuration/${operation}`, url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: device, connectionId: 'connection-1', ...fields }),
    });

  it('reads the classic topology over HTTP and rejects stale or overlapping configuration operations', async () => {
    const topology = decodeScreenConfig(
      readFileSync(new URL('./fixtures/novastar-test.scr', import.meta.url)),
    );
    let release!: () => void;
    controller.readTopology.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          release = () => resolve(topology);
        }),
    );
    const pending = configuration('read');
    await vi.waitFor(() => expect(controller.readTopology).toHaveBeenCalledOnce());
    try {
      expect((await configuration('apply-card')).status).toBe(409);
      expect((await mapping({ path: device, enabled: true })).status).toBe(409);
      expect((await put('brightness', 42, -1)).status).toBe(409);
    } finally {
      release();
    }
    const response = await pending;
    expect(response.status).toBe(200);
    expect((await response.json()).current.targets.length).toBeGreaterThan(0);
    expect((await configuration('apply-topology', { connectionId: 'previous' })).status).toBe(409);
    expect(controller.readTopology).toHaveBeenCalledOnce();
  });

  it('rejects missing and stale SCR revisions over HTTP without writing or restoring', async () => {
    const bytes = readFileSync(new URL('./fixtures/novastar-test.scr', import.meta.url));
    const file = { filename: 'screen.scr', content: bytes.toString('base64') };
    const config = decodeScreenConfig(bytes);
    controller.devices = [{ model: 20, mac: '00:12:34:56:78:9a', portCount: 4 }];
    controller.readTopology.mockResolvedValue(config);
    for (const operation of ['apply-topology', 'restore-topology', 'export-cards']) {
      expect((await configuration(operation, { file })).status).toBe(400);
      expect((await configuration(operation, { file, expectedRevision: 42 })).status).toBe(400);
    }
    expect(controller.readTopology).not.toHaveBeenCalled();
    const { revision } = await (await configuration('read')).json();
    const preview = await (await configuration('inspect-topology', { file })).json();
    expect(preview.sourceRevision).toMatch(/^[a-f0-9]{64}$/);
    expect(preview.sourceRevision).toBe(revision);
    controller.devices = [{ model: 20, mac: '00:12:34:56:78:9b', portCount: 4 }];
    for (const operation of ['apply-topology', 'restore-topology', 'export-cards']) {
      const conflict = await configuration(operation, { file, expectedRevision: revision });
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({ code: 'stale_topology' });
    }
    expect(controller.restoreOscfg).not.toHaveBeenCalled();
    expect(controller.configurationBusy).toBe(false);
  });

  it('requires file contents from the operator for classic configuration requests', async () => {
    const result = await configuration('inspect-card', { filename: '/tmp/config.ncp' });
    expect(result.status).toBe(400);
    expect((await result.json()).message).toContain('файл');
    const invalid = await configuration('inspect-topology', {
      file: { filename: 'file.scr', content: 'invalid!' },
    });
    expect(invalid.status).toBe(400);
    expect(controller.readTopology).not.toHaveBeenCalled();
  });

  it('accepts explicit mapping off with empty receiver topology and reports only acknowledged commands', async () => {
    const changed = vi.fn();
    master.on('change', changed);
    try {
      expect((await mapping({ path: device, enabled: false })).status).toBe(204);
      expect(controller.setMapping).toHaveBeenCalledExactlyOnceWith(false);
      controller.setMapping.mockRejectedValueOnce(new Error('timeout'));
      expect((await mapping({ path: device, enabled: true })).status).toBe(502);
      expect(controller.mappingEnabled).toBe(false);
      expect(changed).toHaveBeenCalledExactlyOnceWith(device, { mappingEnabled: false });
    } finally {
      master.off('change', changed);
    }
  });

  it('rejects invalid mapping requests before issuing a command', async () => {
    for (const body of [
      { enabled: true },
      { path: device },
      { path: device, enabled: 1 },
      { path: 'taurus:*', enabled: false },
    ]) {
      expect((await mapping(body)).status).toBe(400);
    }
    expect((await mapping({ path: 'missing', enabled: true })).status).toBe(404);
    controller.session.connection.isConnected = false;
    expect((await mapping({ path: device, enabled: false })).status).toBe(409);
    expect(controller.setMapping).not.toHaveBeenCalled();
  });

  it('rejects concurrent commands and ignores a late acknowledgement after disconnect', async () => {
    let finish!: () => void;
    controller.setMapping.mockReturnValueOnce(
      new Promise<void>(resolve => {
        finish = resolve;
      }),
    );
    const first = master.setMapping(device, true);
    expect((await mapping({ path: device, enabled: false })).status).toBe(409);
    master['disconnectHandler'](device);
    expect((await mapping({ path: device, enabled: false })).status).toBe(204);
    finish();
    await expect(first).rejects.toMatchObject({ status: 409 });
    expect(controller.mappingEnabled).toBe(false);
  });

  it.each([
    ['mode', controller.WriteDisplayMode, 1],
    ['gamma', controller.WriteGamma, 2],
    [
      'rgbv',
      controller.WriteRGBVBrightness,
      { overall: 80, red: 80, green: 70, blue: 60, vRed: 0 },
    ],
    ['brightness', controller.WriteBrightness, 42],
  ] as const)('checks the %s target before sending a command', async (route, write, value) => {
    const pending = await put(route, value, 0);
    expect(pending.status).toBe(409);
    expect(await pending.text()).toContain('Топология');
    controller.screens = [{}];
    expect((await put(route, value, 1)).status).toBe(400);
    expect(write).not.toHaveBeenCalled();
    expect((await put(route, value, 0)).status).toBe(200);
    expect(write).toHaveBeenCalledExactlyOnceWith(value, 0);
  });

  it.each([-2, 0.5, '0', null])(
    'rejects invalid index %s even with empty topology',
    async index => {
      expect((await put('mode', 1, index)).status).toBe(400);
      expect(controller.WriteDisplayMode).not.toHaveBeenCalled();
    },
  );

  it('keeps the existing default targets and explicit broadcast with empty topology', async () => {
    expect((await put('mode', 1)).status).toBe(409);
    expect((await put('mode', 1, -1)).status).toBe(200);
    expect(controller.WriteDisplayMode).toHaveBeenCalledExactlyOnceWith(1, -1);
    expect((await put('brightness', 25)).status).toBe(200);
    expect(controller.WriteBrightness).toHaveBeenCalledExactlyOnceWith(25, -1);
  });

  it('clears cached state without sending a command when the topology is empty', async () => {
    const onScreen = vi.fn();
    master.once('screen', onScreen);
    try {
      expect((await put('gamma', null, 0)).status).toBe(200);
      expect(controller.WriteGamma).not.toHaveBeenCalled();
      expect(onScreen).toHaveBeenCalledExactlyOnceWith({ path: device, screen: 0 }, 'gamma', null);
    } finally {
      master.off('screen', onScreen);
    }
  });

  it('preserves server errors from the hardware transport', async () => {
    controller.WriteBrightness.mockRejectedValueOnce(new Error('transport failed'));
    expect((await put('brightness', 25)).status).toBe(500);
  });
});
