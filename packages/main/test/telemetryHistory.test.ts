import fs from 'node:fs/promises';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { TelemetryOpts } from '/@common/helpers';

const mocks = await vi.hoisted(async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return {
    root: await mkdtemp(join(tmpdir(), 'gmib-telemetry-')),
    on: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  };
});

vi.mock('electron', () => ({
  app: { getPath: () => mocks.root, on: vi.fn() },
  ipcMain: { on: mocks.on },
}));
vi.mock('electron-log', () => ({
  default: { log: vi.fn(), error: mocks.error, warn: mocks.warn },
}));
vi.mock('../src/config', () => ({ default: { onDidChange: vi.fn() } }));

import { closeDatabase, dbReady, promisifyAll } from '../src/db';

let save: (event: unknown, params: TelemetryOpts) => void;

beforeAll(async () => {
  await dbReady;
  // Keep the daily history cleanup timer local to this suite.
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    await import('../src/history');
    save = mocks.on.mock.calls.find(([event]) => event === 'addTelemetry')![1];
  } finally {
    vi.useRealTimers();
  }
});

afterAll(async () => {
  await closeDatabase();
  await fs.rm(mocks.root, { recursive: true, force: true });
});

const rows = promisifyAll(
  'SELECT * FROM telemetry WHERE address = ? ORDER BY timestamp',
  (address: string) => [address],
);

it('ignores non-finite temperatures received over IPC before writing to SQLite', async () => {
  const valid = { timestamp: Date.now(), address: '1.2.4', x: 0, y: 1, temperature: -0.5 };
  for (const [i, temperature] of [NaN, Infinity, -Infinity].entries()) {
    save({}, { ...valid, x: i + 1, temperature });
  }
  save({}, valid);
  await vi.waitFor(async () => expect(await rows(valid.address)).toEqual([valid]));
  expect(mocks.warn).toHaveBeenCalledTimes(3);
});

it('logs a failed telemetry insert, keeps the original row and accepts later polls', async () => {
  const first = { timestamp: Date.now(), address: '1.2.3', x: 2, y: 1, temperature: 42.5 };
  save({}, first);
  await vi.waitFor(async () => expect(await rows(first.address)).toEqual([first]));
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
  await vi.waitFor(async () => expect(await rows(first.address)).toEqual([first, next]));
});
