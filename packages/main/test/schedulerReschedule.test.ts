import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultCron, type SchedulerJobBase } from '/@common/scheduler';

const mocks = vi.hoisted(() => ({
  root: '',
  action: vi.fn(),
  broadcast: vi.fn(),
  info: vi.fn(),
}));
vi.mock('electron', () => ({ app: { getPath: () => mocks.root, on: vi.fn(), quit: vi.fn() } }));
vi.mock('electron-log', () => ({
  default: { debug: vi.fn(), error: vi.fn(), log: vi.fn(), info: mocks.info, warn: vi.fn() },
}));
vi.mock('../src/licenseState', () => ({ getLicenseState: () => ({ status: 'active' }) }));
vi.mock('../src/page', () => ({ getPage: vi.fn() }));
vi.mock('../src/screen', () => ({
  getPlayer: (id: number) => ({ id }),
  getScreen: (id: number) => ({ id }),
  updateScreen: vi.fn(),
}));
vi.mock('../src/server', () => ({ broadcast: mocks.broadcast }));
vi.mock('../src/screenOutput', () => ({ updateTest: mocks.action }));
vi.mock('../src/playerRuntime', () => ({ updatePlayerRuntime: mocks.action }));
vi.mock('../src/playerOutputHealth', () => ({ checkPlayerOutput: vi.fn() }));
vi.mock('../src/finitePlaybackRegistry', () => ({ isFinitePlaybackActive: vi.fn() }));
vi.mock('../src/finitePlaylistPlayback', () => ({ startFinitePlaylist: vi.fn() }));
vi.mock('../src/openHandler', () => ({ setPlayerOutputWindowsVisibility: vi.fn() }));
vi.mock('../src/playlist', () => ({ getPlaylist: vi.fn(), getPlaylistItems: vi.fn() }));
vi.mock('../src/windowStore', () => ({ findPlayerWindow: vi.fn() }));

beforeAll(async () => {
  mocks.root = await fs.mkdtemp(path.join(os.tmpdir(), 'gmib-reschedule-'));
  const { dbReady, promisifyRun } = await import('../src/db');
  await dbReady;
  await promisifyRun("INSERT INTO player (id, name) VALUES (1, 'Player')")();
  await promisifyRun("INSERT INTO screen (id, name) VALUES (1, 'Screen')")();
});
afterAll(async () => {
  const { closeDatabase } = await import('../src/db');
  await closeDatabase();
  await fs.rm(mocks.root, { recursive: true, force: true });
});
beforeEach(() => {
  vi.clearAllMocks();
});

const runAt = '2026-01-01T10:00:00Z';
const later = '2026-01-01T10:01:00Z';
const base = { name: 'Scheduled', kind: 'once' as const, runAt, priority: 0, enabled: true };

type ScheduleEdit = Partial<
  Pick<SchedulerJobBase, 'name' | 'kind' | 'runAt' | 'cron' | 'expiresAt'>
>;

async function prepare(scope: 'player' | 'gmib') {
  const store = await import('../src/schedulerStore');
  if (scope === 'player') {
    const { runSchedulerJob, executePlayerSchedulerJob } = await import('../src/playerScheduler');
    const input = { ...base, playerId: 1, action: 'play' as const };
    const job = await store.createStoredSchedulerJob('player', input);
    return {
      execute: () => executePlayerSchedulerJob(job, { disableOnce: true }),
      manual: () => runSchedulerJob(job.id),
      executeLatest: async () =>
        executePlayerSchedulerJob((await store.getStoredPlayerSchedulerJob(job.id))!, {
          disableOnce: true,
        }),
      edit: (changes: ScheduleEdit) =>
        store.updateStoredSchedulerJob('player', job.id, { ...input, ...changes }),
      remove: () => store.deleteStoredSchedulerJob('player', job.id),
      read: () => store.getStoredPlayerSchedulerJob(job.id),
    };
  }
  const { runGmibSchedulerJob, executeGmibSchedulerJob } = await import('../src/gmibScheduler');
  const input = { ...base, screenId: 1, action: 'hide-test' as const };
  const job = await store.createStoredSchedulerJob('gmib', input);
  return {
    execute: () => executeGmibSchedulerJob(job, { disableOnce: true }),
    manual: () => runGmibSchedulerJob(job.id),
    executeLatest: async () =>
      executeGmibSchedulerJob((await store.getStoredGmibSchedulerJob(job.id))!, {
        disableOnce: true,
      }),
    edit: (changes: ScheduleEdit) =>
      store.updateStoredSchedulerJob('gmib', job.id, { ...input, ...changes }),
    remove: () => store.deleteStoredSchedulerJob('gmib', job.id),
    read: () => store.getStoredGmibSchedulerJob(job.id),
  };
}

describe.each(['player', 'gmib'] as const)('%s scheduler with SQLite', scope => {
  const notifications = () =>
    mocks.broadcast.mock.calls.filter(
      ([message]) => message.event === (scope === 'player' ? 'scheduler' : 'gmibScheduler'),
    );
  it.each(['success', 'error', 'manual'])(
    'ignores a stale %s completion after a move',
    async kind => {
      const task = await prepare(scope);
      mocks.action.mockImplementationOnce(async () => {
        await task.edit({ runAt: later });
        if (kind === 'error') throw new Error('Old failure');
      });
      const result = await (kind === 'manual' ? task.manual() : task.execute());
      expect(mocks.action).toHaveBeenCalledOnce();
      const expected = {
        runAt: later,
        enabled: true,
        lastStatus: 'idle',
        lastRunAt: undefined,
        lastRunKey: undefined,
        lastMessage: undefined,
      };
      expect(await task.read()).toMatchObject(expected);
      expect(result).toMatchObject({ ...expected, nextRunAt: new Date(later).toISOString() });
      expect(notifications()).toHaveLength(0);
      expect(mocks.info).toHaveBeenCalledWith(expect.stringContaining('Scheduled'));
      if (kind === 'error')
        expect(mocks.info).toHaveBeenCalledWith(expect.stringContaining('Old failure'));
      expect(await task.executeLatest()).toMatchObject({
        runAt: later,
        enabled: false,
        lastStatus: 'success',
      });
      expect(mocks.action).toHaveBeenCalledTimes(2);
      expect(notifications()).toHaveLength(1);
    },
  );

  it('skips an old queued occurrence after moving away and back', async () => {
    const task = await prepare(scope);
    await task.edit({ runAt: later });
    await task.edit({ runAt });
    expect(await task.execute()).toMatchObject({ enabled: true, lastStatus: 'idle' });
    expect(mocks.action).not.toHaveBeenCalled();
    expect(notifications()).toHaveLength(0);
  });

  it('still notifies on rename when an old cron row acquires the default seconds field', async () => {
    const task = await prepare(scope);
    const { promisifyRun } = await import('../src/db');
    const cron = defaultCron();
    const schedule = { kind: 'cron' as const, cron, runAt: undefined };
    const job = await task.edit(schedule);
    const { seconds: _seconds, ...legacy } = cron;
    await promisifyRun('UPDATE schedulerJob SET cron = ? WHERE id = ?')(
      JSON.stringify(legacy),
      job!.id,
    );
    mocks.action.mockImplementationOnce(async () => {
      await task.edit({ ...schedule, name: 'Renamed' });
    });
    expect(await task.executeLatest()).toMatchObject({
      enabled: true,
      name: 'Renamed',
      lastStatus: 'success',
    });
    expect(notifications()).toHaveLength(1);
  });

  it('records expiry only once and does not invoke the action', async () => {
    const task = await prepare(scope);
    await task.edit({
      kind: 'cron',
      cron: defaultCron(),
      runAt: undefined,
      expiresAt: '2020-01-01T00:00:00Z',
    });
    expect(await task.executeLatest()).toMatchObject({
      enabled: false,
      lastStatus: 'success',
      lastMessage: 'Срок действия задания истёк',
    });
    await task.executeLatest();
    expect(mocks.action).not.toHaveBeenCalled();
    expect(notifications()).toHaveLength(1);
  });

  it('does not publish the old result after changing to cron', async () => {
    const task = await prepare(scope);
    mocks.action.mockImplementationOnce(async () => {
      await task.edit({ kind: 'cron', cron: defaultCron(), runAt: undefined });
    });
    expect(await task.execute()).toMatchObject({ kind: 'cron', enabled: true, lastStatus: 'idle' });
    expect(notifications()).toHaveLength(0);
  });

  it('does not return or announce a deleted job', async () => {
    const task = await prepare(scope);
    mocks.action.mockImplementationOnce(async () => {
      await task.remove();
    });
    expect(await task.execute()).toBeUndefined();
    expect(notifications()).toHaveLength(0);
  });

  it('keeps the result and the new name when only the name changed', async () => {
    const task = await prepare(scope);
    mocks.action.mockImplementationOnce(async () => {
      await task.edit({ name: 'Renamed' });
    });
    expect(await task.execute()).toMatchObject({
      name: 'Renamed',
      enabled: false,
      lastStatus: 'success',
    });
    expect(notifications()).toHaveLength(1);
    expect(notifications()[0][0].data.at(-1)).toMatchObject({
      name: 'Renamed',
      status: 'success',
      message: 'Задание "Renamed" выполнено',
    });
  });

  it('keeps a manual run enabled and consumes an unchanged automatic run on error', async () => {
    const task = await prepare(scope);
    expect(await task.manual()).toMatchObject({ enabled: true, lastStatus: 'success' });
    mocks.action.mockRejectedValueOnce(new Error('Action failure'));
    expect(await task.execute()).toMatchObject({
      enabled: false,
      lastStatus: 'error',
      lastMessage: 'Action failure',
    });
    expect(notifications()).toHaveLength(2);
  });
});
