import { expect, it, vi } from 'vitest';
const legacy = vi.hoisted(() => ({ setStop: (_id: string) => {} }));
vi.mock('../src/db', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=OFF');
  const source = readFileSync(new URL('../src/db.ts', import.meta.url), 'utf8');
  const schema = source.match(/CREATE TABLE IF NOT EXISTS schedulerJob \([\s\S]*?\n      \)/)![0];
  db.exec(schema);
  legacy.setStop = id => {
    db.prepare('UPDATE schedulerJob SET stopOnExpiry = 1 WHERE id = ?').run(id);
  };
  const query =
    (method: string) =>
    (sql: string, encode: (...args: any[]) => any, decode = (v: any) => v) =>
    async (...args: any[]) => {
      const params = encode(...args);
      const statement = db.prepare(sql);
      const value = (statement as any)[method](...(Array.isArray(params) ? params : [params]));
      return method === 'all'
        ? value.map(decode)
        : method === 'get'
          ? value && decode(value)
          : value;
    };
  return {
    promisifyRun: query('run'),
    promisifyGet: query('get'),
    promisifyAll: query('all'),
    removeNull: (v: any) =>
      Object.fromEntries(Object.entries(v).filter(([, value]) => value !== null)),
  };
});
import {
  claimExpiredGmibSchedulerJob,
  getStoredGmibSchedulerJob,
  createStoredSchedulerJob,
  deleteStoredSchedulerJob,
  getStoredPlayerSchedulerJob,
  updateStoredSchedulerJob,
  updateStoredSchedulerJobResult,
  claimExpiredPlayerSchedulerJob,
} from '../src/schedulerStore';
import { defaultCron, type PlayerSchedulerJobInput } from '/@common/scheduler';
const input: PlayerSchedulerJobInput = {
  name: 'Finite',
  playerId: 1,
  playlistId: 2,
  kind: 'once',
  runAt: '2026-11-02T18:00:00Z',
  enabled: true,
  priority: 0,
  action: 'play-playlist-times',
  repeatCount: 3,
  completionAction: 'hide',
};
it('persists and updates finite playback parameters through actual SQLite', async () => {
  const job = await createStoredSchedulerJob('player', input);
  expect(await getStoredPlayerSchedulerJob(job.id)).toMatchObject({
    repeatCount: 3,
    completionAction: 'hide',
  });
  await updateStoredSchedulerJob('player', job.id, {
    ...input,
    repeatCount: 2,
    completionAction: 'stop',
  });
  expect(await getStoredPlayerSchedulerJob(job.id)).toMatchObject({
    repeatCount: 2,
    completionAction: 'stop',
  });
});
it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
  'rejects invalid repeat count %s',
  async repeatCount => {
    await expect(createStoredSchedulerJob('player', { ...input, repeatCount })).rejects.toThrow();
  },
);
it('rejects missing playlist and invalid completion action', async () => {
  await expect(
    createStoredSchedulerJob('player', { ...input, playlistId: undefined }),
  ).rejects.toThrow();
  await expect(
    createStoredSchedulerJob('player', { ...input, completionAction: 'invalid' as never }),
  ).rejects.toThrow();
});

it('persists, clears and atomically claims player task expiry', async () => {
  const expiry = {
    ...input,
    kind: 'cron' as const,
    expiresAt: '2026-11-14T14:00:00',
  };
  const job = await createStoredSchedulerJob('player', expiry);
  expect(await getStoredPlayerSchedulerJob(job.id)).toMatchObject({
    expiresAt: expiry.expiresAt,
  });
  expect(await claimExpiredPlayerSchedulerJob(job)).toBe(true);
  expect(await claimExpiredPlayerSchedulerJob(job)).toBe(false);
  await updateStoredSchedulerJob('player', job.id, {
    ...expiry,
    expiresAt: '',
  });
  expect(await getStoredPlayerSchedulerJob(job.id)).toMatchObject({
    expiresAt: undefined,
  });
});
it.each([{ expiresAt: 'garbage' }, { expiresAt: 123 }])(
  'rejects invalid expiry parameters %j',
  async parameters => {
    await expect(
      createStoredSchedulerJob('player', {
        ...input,
        kind: 'cron',
        ...parameters,
      } as PlayerSchedulerJobInput),
    ).rejects.toThrow();
  },
);
it('rejects expiry on a single occurrence', async () => {
  await expect(
    createStoredSchedulerJob('player', { ...input, expiresAt: '2026-11-14T14:00:00' }),
  ).rejects.toThrow();
});
it('does not restore stale task parameters or enablement when a running action finishes', async () => {
  const job = await createStoredSchedulerJob('player', { ...input, kind: 'cron' });
  await updateStoredSchedulerJob('player', job.id, {
    ...input,
    kind: 'cron',
    name: 'Edited',
    enabled: false,
    expiresAt: '2026-11-14T14:00:00',
  });
  await updateStoredSchedulerJobResult('player', job, { enabled: true, lastStatus: 'success' });
  expect(await getStoredPlayerSchedulerJob(job.id)).toMatchObject({
    name: 'Edited',
    enabled: false,
    expiresAt: '2026-11-14T14:00:00',
    lastStatus: 'success',
  });
});

const completion = {
  enabled: false,
  lastRunAt: input.runAt,
  lastRunKey: 'previous-run',
  lastStatus: 'success' as const,
  lastMessage: 'Done',
};
const pending = {
  enabled: true,
  lastRunAt: undefined,
  lastRunKey: undefined,
  lastStatus: 'idle',
  lastMessage: undefined,
};

it('rejects a late finish after moving a job, even when moved back to the original time', async () => {
  const first = await createStoredSchedulerJob('player', input);
  const later = { ...input, runAt: '2026-11-02T18:01:00Z' };
  const moved = await updateStoredSchedulerJob('player', first.id, later);
  expect(await updateStoredSchedulerJobResult('player', first, completion)).toBe(false);
  expect(await getStoredPlayerSchedulerJob(first.id)).toMatchObject({
    ...pending,
    runAt: later.runAt,
  });
  const restored = await updateStoredSchedulerJob('player', first.id, input);
  expect(await updateStoredSchedulerJobResult('player', first, completion)).toBe(false);
  expect(await updateStoredSchedulerJobResult('player', moved!, completion)).toBe(false);
  expect(await getStoredPlayerSchedulerJob(first.id)).toMatchObject(pending);
  expect(await updateStoredSchedulerJobResult('player', restored!, completion)).toBe(true);
  expect(await getStoredPlayerSchedulerJob(first.id)).toMatchObject(completion);
});

it('keeps the active run on rename and keeps revision metadata out of the API', async () => {
  const job = await createStoredSchedulerJob('player', input);
  const running = await getStoredPlayerSchedulerJob(job.id);
  const renamed = await updateStoredSchedulerJob('player', job.id, { ...input, name: 'Renamed' });
  expect(JSON.stringify([job, running, renamed])).not.toContain('scheduleRevision');
  expect(await updateStoredSchedulerJobResult('player', running!, completion)).toBe(true);
  expect(await getStoredPlayerSchedulerJob(job.id)).toMatchObject({
    ...completion,
    name: 'Renamed',
  });
});

it('preserves a completion between reading and saving a rename', async () => {
  const job = await createStoredSchedulerJob('player', input);
  const rename = updateStoredSchedulerJob('player', job.id, { ...input, name: 'Renamed' });
  await updateStoredSchedulerJobResult('player', job, completion);
  expect(await rename).toMatchObject({ ...completion, name: 'Renamed' });
  expect(await getStoredPlayerSchedulerJob(job.id)).toMatchObject({
    ...completion,
    name: 'Renamed',
  });
});

it('rejects the old result when a deleted job is recreated with the same id and schedule', async () => {
  const old = await createStoredSchedulerJob('player', input);
  await deleteStoredSchedulerJob('player', old.id);
  expect(await updateStoredSchedulerJobResult('player', old, completion)).toBe(false);
  await createStoredSchedulerJob('player', { ...input, id: old.id });
  expect(await updateStoredSchedulerJobResult('player', old, completion)).toBe(false);
  expect(await getStoredPlayerSchedulerJob(old.id)).toMatchObject(pending);
});

it('cannot restore a stale revision when two editors save concurrently', async () => {
  const first = await createStoredSchedulerJob('player', input);
  await Promise.all([
    updateStoredSchedulerJob('player', first.id, { ...input, runAt: '2026-11-02T18:01:00Z' }),
    updateStoredSchedulerJob('player', first.id, { ...input, name: 'Updated' }),
  ]);
  expect(await updateStoredSchedulerJobResult('player', first, completion)).toBe(false);
  expect(await getStoredPlayerSchedulerJob(first.id)).toMatchObject(pending);
});

it('invalidates old GMIB results on switching schedule kind and editing cron', async () => {
  const base = {
    name: 'Output',
    action: 'hide-test' as const,
    screenId: 1,
    enabled: true,
    priority: 0,
  };
  const once = await createStoredSchedulerJob('gmib', {
    ...base,
    kind: 'once',
    runAt: input.runAt,
  });
  const recurring = { ...base, kind: 'cron' as const, cron: defaultCron() };
  const previous = await updateStoredSchedulerJob('gmib', once.id, recurring);
  expect(await updateStoredSchedulerJobResult('gmib', once, completion)).toBe(false);
  const cron = defaultCron();
  cron.minutes.every = 7;
  const current = await updateStoredSchedulerJob('gmib', once.id, { ...recurring, cron });
  expect(
    await updateStoredSchedulerJobResult('gmib', previous!, { ...completion, enabled: true }),
  ).toBe(false);
  expect(await getStoredGmibSchedulerJob(once.id)).toMatchObject({ ...pending, cron });
  expect(await updateStoredSchedulerJobResult('gmib', current!, { lastStatus: 'success' })).toBe(
    true,
  );
});

it('does not expire a replacement schedule with the same deadline', async () => {
  const recurring = {
    ...input,
    kind: 'cron' as const,
    cron: defaultCron(),
    expiresAt: '2026-11-14T14:00:00',
  };
  const old = await createStoredSchedulerJob('player', recurring);
  const cron = defaultCron();
  cron.minutes.every = 7;
  const latest = await updateStoredSchedulerJob('player', old.id, { ...recurring, cron });
  expect(await claimExpiredPlayerSchedulerJob(old)).toBe(false);
  expect(await claimExpiredPlayerSchedulerJob(latest!)).toBe(true);
});

it('persists, atomically expires and clears GMIB deadlines without touching other parameters', async () => {
  const input = {
    kind: 'cron' as const,
    name: 'Output',
    enabled: true,
    priority: 0,
    action: 'show-test' as const,
    screenId: 1,
    testId: 'test',
    expiresAt: '2026-11-14T14:00:00',
  };
  const job = await createStoredSchedulerJob('gmib', input);
  expect(await getStoredGmibSchedulerJob(job.id)).toMatchObject(input);
  await updateStoredSchedulerJob('gmib', job.id, { ...input, expiresAt: '2026-11-15T14:00:00' });
  expect(await claimExpiredGmibSchedulerJob(job)).toBe(false);
  await updateStoredSchedulerJob('gmib', job.id, input);
  expect(await claimExpiredGmibSchedulerJob(job)).toBe(true);
  expect(await claimExpiredGmibSchedulerJob(job)).toBe(false);
  expect(await getStoredGmibSchedulerJob(job.id)).toMatchObject({ enabled: false, testId: 'test' });
  await updateStoredSchedulerJob('gmib', job.id, { ...input, expiresAt: '' });
  expect(await getStoredGmibSchedulerJob(job.id)).toMatchObject({
    expiresAt: undefined,
    enabled: true,
  });
  await expect(
    createStoredSchedulerJob('gmib', { ...input, expiresAt: 'invalid' }),
  ).rejects.toThrow();
  await expect(createStoredSchedulerJob('gmib', { ...input, kind: 'once' })).rejects.toThrow();
});

it('ignores legacy stop flags in requests and stored rows', async () => {
  const oldInput = {
    ...input,
    kind: 'cron' as const,
    expiresAt: '2026-11-14T14:00:00',
    stopOnExpiry: true,
  };
  const job = await createStoredSchedulerJob('player', oldInput);
  expect(job).not.toHaveProperty('stopOnExpiry');
  legacy.setStop(job.id);
  const saved = await getStoredPlayerSchedulerJob(job.id);
  expect(saved).not.toHaveProperty('stopOnExpiry');
  expect(await claimExpiredPlayerSchedulerJob(saved!)).toBe(true);
  const updated = await updateStoredSchedulerJob('player', job.id, { ...oldInput, expiresAt: '' });
  expect(updated).not.toHaveProperty('stopOnExpiry');
  expect(await getStoredPlayerSchedulerJob(job.id)).not.toHaveProperty('stopOnExpiry');
});

it.each(Object.keys(defaultCron()) as (keyof ReturnType<typeof defaultCron>)[])(
  'rejects an empty selection for %s on create and update',
  async field => {
    const cron = defaultCron();
    const job = await createStoredSchedulerJob('player', { ...input, kind: 'cron', cron });
    cron[field] = { mode: 'select', every: 1, selected: [] };
    const invalid = { ...input, kind: 'cron' as const, cron };
    await expect(createStoredSchedulerJob('player', invalid)).rejects.toThrow('Выберите');
    await expect(updateStoredSchedulerJob('player', job.id, invalid)).rejects.toThrow('Выберите');
    expect((await getStoredPlayerSchedulerJob(job.id))?.cron).toEqual(defaultCron());
  },
);

it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('rejects item number %s', async itemNumber => {
  await expect(
    createStoredSchedulerJob('player', { ...input, action: 'play-item', itemNumber }),
  ).rejects.toThrow('Номер ролика');
});
it('keeps the legacy default first item when no item number was supplied', async () => {
  const job = await createStoredSchedulerJob('player', { ...input, action: 'play-item' });
  expect((await getStoredPlayerSchedulerJob(job.id))?.itemNumber).toBeUndefined();
});
