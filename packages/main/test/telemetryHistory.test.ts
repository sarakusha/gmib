import fs from 'node:fs/promises';
import { afterAll, expect, it, vi } from 'vitest';

const mocks = await vi.hoisted(async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return {
    root: await mkdtemp(join(tmpdir(), 'gmib-telemetry-')),
    on: vi.fn(),
    error: vi.fn(),
  };
});

vi.mock('electron', () => ({
  app: { getPath: () => mocks.root, on: vi.fn() },
  ipcMain: { on: mocks.on },
}));
vi.mock('electron-log', () => ({ default: { log: vi.fn(), error: mocks.error } }));
vi.mock('../src/config', () => ({ default: { onDidChange: vi.fn() } }));

import { closeDatabase, dbReady, promisifyAll } from '../src/db';

afterAll(async () => {
  await closeDatabase();
  await fs.rm(mocks.root, { recursive: true, force: true });
});

it('logs a failed telemetry insert, keeps the original row and accepts later polls', async () => {
  await dbReady;
  // Keep the daily history cleanup timer local to this test.
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    await import('../src/history');
  } finally {
    vi.useRealTimers();
  }
  const [, save] = mocks.on.mock.calls.find(([event]) => event === 'addTelemetry')!;
  const rows = promisifyAll('SELECT * FROM telemetry ORDER BY timestamp', () => []);
  const first = { timestamp: Date.now(), address: '1.2.3', x: 2, y: 1, temperature: 42.5 };
  save({}, first);
  await vi.waitFor(async () => expect(await rows()).toEqual([first]));
  const duplicate = { ...first, temperature: 17 };
  save({}, duplicate);
  await vi.waitFor(() =>
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('telemetry'),
      duplicate,
      expect.objectContaining({ code: 'SQLITE_CONSTRAINT' }),
    ),
  );
  const next = { ...duplicate, timestamp: first.timestamp + 1 };
  save({}, next);
  await vi.waitFor(async () => expect(await rows()).toEqual([first, next]));
});
