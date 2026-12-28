import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import log from 'electron-log';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PluginArchiveInspection, PluginCatalogEntry, PluginStatus } from '/@common/plugins';

vi.mock('electron-log', () => ({ default: { error: vi.fn(), warn: vi.fn() } }));
vi.mock('electron', () => ({ app: { getPath: vi.fn(() => tmpdir()) } }));
vi.mock('../src/pluginCatalog', () => ({
  downloadOfficialPluginArchive: vi.fn(),
  listOfficialPlugins: vi.fn(async () => []),
}));
vi.mock('../src/pluginHost', () => ({
  inspectPluginArchive: vi.fn(),
  installPluginFromArchive: vi.fn(),
  isPluginRunning: vi.fn(() => false),
  listPlugins: vi.fn(async () => []),
  setPluginEnabled: vi.fn(),
  uninstallPlugin: vi.fn(),
}));

import { createPluginLifecycleService } from '../src/pluginLifecycle';

const sha256 = 'a'.repeat(64);
const pin = { id: 'sample', version: '1.0.0', sha256 };
const consent = { permissions: ['storage' as const], trustedBackend: true };
const manifest = {
  id: 'sample',
  name: 'Sample',
  version: '1.0.0',
  gmibApi: '^1.0.0',
  main: 'main.cjs',
  permissions: ['storage' as const],
};
const status = (enabled = true): PluginStatus => ({
  manifest,
  enabled,
  loaded: false,
  runningEnabled: false,
  restartRequired: true,
  archiveSha256: sha256,
});
const inspection = (installed?: PluginStatus): PluginArchiveInspection => ({
  manifest,
  sha256,
  size: 100,
  ...(installed ? { installed } : {}),
});
const entry: PluginCatalogEntry = {
  manifest,
  publisher: { id: 'sarakusha', name: 'gmib', verified: true },
  repository: 'https://github.com/sarakusha/gmib-plugins',
  release: { url: 'https://example.invalid/sample', sha256, size: 100 },
};

const harness = (overrides: Record<string, unknown> = {}) => {
  const dependencies = {
    catalog: vi.fn(async () => [entry]),
    downloadOfficial: vi.fn(async () => Buffer.from('archive')),
    inspectArchive: vi.fn(async () => inspection()),
    installArchive: vi.fn(async (_archivePath: string) => ({ plugin: status(), updated: false })),
    isRunning: vi.fn(() => false),
    list: vi.fn(async () => [] as PluginStatus[]),
    setEnabled: vi.fn(async (_id: string, enabled: boolean) => status(enabled)),
    temporaryDirectory: vi.fn(() => fs.mkdtemp(path.join(tmpdir(), 'gmib-test-plugin-'))),
    uninstall: vi.fn(async () => true),
    ...overrides,
  };
  return { dependencies, service: createPluginLifecycleService(dependencies) };
};

describe('plugin lifecycle service', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('reports the same safe diagnostic to the local installer and the host log', async () => {
    const { dependencies, service } = harness();
    dependencies.downloadOfficial.mockRejectedValueOnce(
      new Error('HTTP 503 https://user:pass@example.org/private?token=hidden\nRetry later'),
    );
    const failure = await service.installOfficial(pin, consent, true).catch(error => error);
    expect(failure).toMatchObject({
      code: 'plugin_lifecycle_failed',
      status: 500,
      message: expect.stringMatching(/sample.*1\.0\.0.*скач.*HTTP 503.*example.org/i),
    });
    expect(log.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(failure.message));
    expect(failure.message).not.toMatch(/pass|private|hidden|\n/);
    expect(dependencies.installArchive).not.toHaveBeenCalled();
  });

  it('reports catalog failures before download and keeps existing conflict codes', async () => {
    const { dependencies, service } = harness();
    dependencies.catalog.mockRejectedValueOnce(new Error('net::ERR_NAME_NOT_RESOLVED'));
    await expect(service.catalog()).rejects.toMatchObject({
      message: expect.stringContaining('net::ERR_NAME_NOT_RESOLVED'),
      status: 500,
    });
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('net::ERR_NAME_NOT_RESOLVED'));
    await expect(
      service.installOfficial(pin, { ...consent, permissions: [] }, true),
    ).rejects.toMatchObject({ code: 'permissions_not_accepted', status: 409 });
    expect(log.error).toHaveBeenCalledTimes(2);
    expect(dependencies.downloadOfficial).not.toHaveBeenCalled();
  });

  it('keeps the archive until the installer finishes and reports its filesystem failure', async () => {
    const { dependencies, service } = harness();
    const cleanup = vi.spyOn(fs, 'rm');
    let file = '';
    dependencies.installArchive.mockImplementationOnce(async (archivePath: string) => {
      file = archivePath;
      await Promise.resolve();
      expect(cleanup).not.toHaveBeenCalled();
      await fs.readFile(file);
      throw Object.assign(new Error("EACCES: permission denied, rename '/private/user/plugin'"), {
        code: 'EACCES',
        path: '/private/user/plugin',
      });
    });
    await expect(service.installOfficial(pin, consent, true)).rejects.toMatchObject({
      message: expect.stringMatching(/sample.*установ.*EACCES/i),
      status: 500,
    });
    expect(log.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('EACCES'));
    expect(log.error).not.toHaveBeenCalledWith(expect.stringContaining('/private/user'));
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not mask a bad archive if removing the temporary directory also fails', async () => {
    const { dependencies, service } = harness();
    dependencies.inspectArchive.mockRejectedValueOnce(new Error('Архив плагина пуст'));
    const remove = fs.rm;
    vi.spyOn(fs, 'rm').mockImplementationOnce(async (...args) => {
      await remove(...args);
      throw new Error('EBUSY');
    });
    await expect(service.installOfficial(pin, consent, true)).rejects.toThrow(
      /sample.*проверка архива.*Архив плагина пуст/,
    );
    expect(log.error).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('Архив плагина пуст'),
    );
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('EBUSY'));
    expect(dependencies.installArchive).not.toHaveBeenCalled();
  });

  it('requires the exact permission and trusted-backend consent', async () => {
    const { dependencies, service } = harness();
    await expect(
      service.installArchive(
        '/tmp/plugin',
        sha256,
        { permissions: [], trustedBackend: true },
        true,
      ),
    ).rejects.toMatchObject({ code: 'permissions_not_accepted', status: 409 });
    await expect(
      service.installArchive(
        '/tmp/plugin',
        sha256,
        { permissions: ['storage'], trustedBackend: false },
        true,
      ),
    ).rejects.toMatchObject({ code: 'trusted_backend_not_accepted', status: 409 });
    expect(dependencies.installArchive).not.toHaveBeenCalled();
  });

  it('returns a no-op for the same archive, version, and enabled state', async () => {
    const installed = status(true);
    const { dependencies, service } = harness({
      inspectArchive: vi.fn(async () => inspection(installed)),
    });
    await expect(
      service.installArchive(
        '/tmp/plugin',
        sha256,
        { permissions: ['storage'], trustedBackend: true },
        true,
      ),
    ).resolves.toMatchObject({ changed: false, plugin: installed });
    expect(dependencies.installArchive).not.toHaveBeenCalled();
  });

  it('rejects an official version or hash absent from the current catalog', async () => {
    const { dependencies, service } = harness();
    await expect(
      service.inspectOfficial({ id: 'sample', version: '0.9.0', sha256 }),
    ).rejects.toMatchObject({ code: 'official_release_unavailable', status: 409 });
    expect(dependencies.downloadOfficial).not.toHaveBeenCalled();
  });

  it('treats uninstall of an absent plugin as a no-op', async () => {
    const { dependencies, service } = harness();
    await expect(service.uninstall('absent')).resolves.toEqual({
      changed: false,
      restartRequired: false,
    });
    expect(dependencies.uninstall).not.toHaveBeenCalled();
  });

  it('keeps restartRequired truthful when an already removed plugin is still running', async () => {
    const { dependencies, service } = harness({ isRunning: vi.fn(() => true) });
    await expect(service.uninstall('sample')).resolves.toEqual({
      changed: false,
      restartRequired: true,
    });
    expect(dependencies.uninstall).not.toHaveBeenCalled();
  });
});
