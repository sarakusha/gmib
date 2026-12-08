import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import master from '../src/MasterBrowser';
import api from '../src/novastarApi';

vi.mock('../src/screen', () => ({}));
vi.mock('../src/localConfig', () => ({ default: {} }));
vi.mock('../src/licenseState', () => ({}));

const device = '192.0.2.1:5200';
const controller = {
  screens: [] as object[],
  WriteDisplayMode: vi.fn(),
  WriteGamma: vi.fn(),
  WriteRGBVBrightness: vi.fn(),
  WriteBrightness: vi.fn(),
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
    vi.resetAllMocks();
  });

  const put = (operation: string, value: unknown, screen?: unknown) =>
    fetch(`${url}/${operation}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: device, value, screen }),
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
