import type * as Core from '@nibus/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Config, configFromClient } from '/@common/config';
import { validateConfig } from '/@common/schema';
import type * as Nibus from './nibus';

const session = vi.hoisted(() => ({
  on: vi.fn(),
  setLogLevel: vi.fn(),
  reloadDevices: vi.fn(),
  getBrightnessHistory: vi.fn(),
  saveConfig: vi.fn(),
}));
const host = vi.hoisted(() => ({
  isRemoteSession: true,
  version: undefined as string | undefined,
  host: 'test',
  port: 9001,
}));
vi.mock('/@common/remote', () => host);
vi.mock('@nibus/core', async importOriginal => ({
  ...(await importOriginal<typeof Core>()),
  getNibusSession: () => session,
}));
vi.mock('electron', () => ({ ipcRenderer: { on: vi.fn(), once: vi.fn() } }));
vi.mock('./externalMibs', () => ({ initializeExternalMibs: vi.fn() }));
vi.mock('../common/identify', () => ({}));
vi.mock('../common/ipcDispatch', () => ({ default: vi.fn() }));

describe('NovaStar master priority in NiBUS configuration', () => {
  let sendConfig: typeof Nibus.sendConfig;
  beforeAll(async () => {
    vi.stubGlobal('window', { addEventListener: vi.fn() });
    vi.stubGlobal('document', { readyState: 'loading' });
    ({ sendConfig } = await import('./nibus'));
  });
  afterAll(() => vi.unstubAllGlobals());

  it.each([
    [true, undefined, false],
    [true, 'unknown', false],
    [true, '5.8.1', false],
    [true, '5.8.2', true],
    [true, '5.9.0', true],
    [false, undefined, true],
  ])(
    'checks the actual host (remote %s, version %s) before saving a full config',
    (remote, version, supported) => {
      host.isRemoteSession = remote;
      host.version = version;
      session.saveConfig.mockClear();
      const config = { version: '5.9.0', brightness: 49, disableNet: false };
      const state = { ...config, loading: false, novastarMasterPriority: 81 };
      sendConfig(state);
      sendConfig.flush();
      expect(session.saveConfig).toHaveBeenCalledExactlyOnceWith(
        supported ? { ...config, novastarMasterPriority: 81 } : config,
      );
      expect(state.novastarMasterPriority).toBe(81);
    },
  );

  it('keeps the priority when a legacy client edits brightness but accepts an explicit zero', () => {
    const saved = { brightness: 50, novastarMasterPriority: 100 } as Config;
    const legacy = { brightness: 25 } as Config;
    expect(configFromClient(saved, legacy)).toEqual({
      brightness: 25,
      novastarMasterPriority: 100,
    });
    expect(
      configFromClient(saved, { ...legacy, novastarMasterPriority: 0 }).novastarMasterPriority,
    ).toBe(0);
  });

  it('accepts only integer priorities from 0 to 100 and keeps older configurations valid', () => {
    expect(validateConfig({})).toBe(true);
    for (const novastarMasterPriority of [0, 1, 100]) {
      expect(validateConfig({ novastarMasterPriority })).toBe(true);
    }
    for (const novastarMasterPriority of [-1, 4.5, 101, '42', null]) {
      expect(validateConfig({ novastarMasterPriority })).toBe(false);
    }
  });
});
