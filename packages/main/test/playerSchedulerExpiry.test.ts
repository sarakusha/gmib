import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultCron, getNextRunAt, type PlayerSchedulerJob } from '/@common/scheduler';

const mocks = vi.hoisted(() => ({
  jobs: new Map<string, PlayerSchedulerJob>(),
  getPlayer: vi.fn(),
  playlist: vi.fn(),
  items: vi.fn(),
  updatePlayer: vi.fn(),
  broadcast: vi.fn(),
  stop: vi.fn(),
}));
vi.mock('../src/finitePlaybackRegistry', () => ({ isFinitePlaybackActive: () => false }));
vi.mock('../src/finitePlaylistPlayback', () => ({ startFinitePlaylist: vi.fn() }));
vi.mock('../src/openHandler', () => ({ setPlayerOutputWindowsVisibility: vi.fn() }));
vi.mock('../src/playlist', () => ({ getPlaylist: mocks.playlist, getPlaylistItems: mocks.items }));
vi.mock('../src/playerRuntime', () => ({ updatePlayerRuntime: mocks.updatePlayer }));
vi.mock('../src/playerOutputHealth', () => ({ checkPlayerOutput: vi.fn() }));
vi.mock('../src/screen', () => ({ getPlayer: mocks.getPlayer }));
vi.mock('../src/server', () => ({ broadcast: mocks.broadcast }));
vi.mock('../src/windowStore', () => ({
  findPlayerWindow: () => ({ webContents: { send: mocks.stop } }),
}));
vi.mock('electron-log', () => ({ default: { info: vi.fn() } }));
vi.mock('../src/schedulerStore', () => ({
  scheduleRevision: Symbol('scheduleRevision'),
  createStoredSchedulerJob: vi.fn(),
  deleteStoredSchedulerJob: vi.fn(),
  getStoredPlayerSchedulerJob: async (id: string) => mocks.jobs.get(id),
  getStoredPlayerSchedulerJobs: async () => [...mocks.jobs.values()],
  updateStoredSchedulerJob: vi.fn(),
  updateStoredSchedulerJobResult: async (
    _scope: string,
    job: PlayerSchedulerJob,
    result: Partial<PlayerSchedulerJob>,
  ) => {
    const current = mocks.jobs.get(job.id);
    if (!current) return false;
    mocks.jobs.set(job.id, { ...current, ...result });
    return true;
  },
  claimExpiredPlayerSchedulerJob: async (job: PlayerSchedulerJob) => {
    const current = mocks.jobs.get(job.id);
    if (!current?.enabled || current.expiresAt !== job.expiresAt) return false;
    mocks.jobs.set(job.id, {
      ...current,
      enabled: false,
      lastStatus: 'success',
      lastMessage: 'Срок действия задания истёк',
    });
    return true;
  },
}));

const deadline = '2026-11-14T14:00:00Z';
const makeJob = (overrides: Partial<PlayerSchedulerJob> = {}): PlayerSchedulerJob => ({
  id: 'event',
  name: 'Open day',
  playerId: 1,
  action: 'play',
  kind: 'cron',
  enabled: true,
  priority: 0,
  cron: defaultCron(),
  expiresAt: deadline,
  ...overrides,
});

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(deadline));
  mocks.jobs.clear();
  mocks.getPlayer.mockResolvedValue({ id: 1, autoPlay: true });
  mocks.updatePlayer.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

describe('player scheduler Next', () => {
  const once = makeJob({ action: 'next', kind: 'once', runAt: deadline });

  it.each([
    { playlistId: null, manual: false, message: 'Текущий плейлист не выбран' },
    { playlistId: 2, manual: false, message: 'Плейлист пуст' },
    { playlistId: 2, manual: true, message: 'Плейлист пуст' },
  ])(
    'reports "$message" without touching playback (manual=$manual)',
    async ({ playlistId, manual, message }) => {
      mocks.jobs.set(once.id, once);
      mocks.getPlayer.mockResolvedValue({ id: 1, playlistId, autoPlay: false });
      mocks.items.mockResolvedValue([]);
      const { executePlayerSchedulerJob, runSchedulerJob } = await import('../src/playerScheduler');
      const result = manual
        ? await runSchedulerJob(once.id)
        : await executePlayerSchedulerJob(once, { disableOnce: true });

      expect(result).toMatchObject({ lastStatus: 'error', lastMessage: message, enabled: manual });
      expect(mocks.items).toHaveBeenCalledTimes(playlistId == null ? 0 : 1);
      expect(mocks.updatePlayer).not.toHaveBeenCalled();
      expect(mocks.broadcast).toHaveBeenCalledExactlyOnceWith({
        event: 'scheduler',
        data: [1, { id: once.id, name: once.name, status: 'error', message }],
        all: true,
      });
    },
  );

  it.each([
    { ids: ['a', 'b'], current: undefined, next: 'a' },
    { ids: ['a', 'b'], current: 'removed', next: 'a' },
    { ids: ['a', 'b'], current: 'a', next: 'b' },
    { ids: ['a', 'b'], current: 'b', next: 'a' },
    { ids: ['a'], current: 'a', next: 'a' },
  ])('advances from $current to $next in $ids', async ({ ids, current, next }) => {
    mocks.jobs.set(once.id, once);
    mocks.getPlayer.mockResolvedValue({ id: 1, playlistId: 2, current, autoPlay: false });
    mocks.items.mockResolvedValue(ids.map(id => ({ id })));
    const { executePlayerSchedulerJob } = await import('../src/playerScheduler');
    expect(await executePlayerSchedulerJob(once, { disableOnce: true })).toMatchObject({
      lastStatus: 'success',
    });
    expect(mocks.updatePlayer).toHaveBeenCalledExactlyOnceWith(
      { id: 1, playlistId: 2, current: next, autoPlay: true },
      { openHidden: true },
    );
  });

  it('honors expiry during the playlist read even when the list is empty', async () => {
    vi.setSystemTime(new Date('2026-11-14T13:59:59Z'));
    const job = makeJob({ action: 'next' });
    mocks.jobs.set(job.id, job);
    mocks.getPlayer.mockResolvedValue({ id: 1, playlistId: 2 });
    mocks.items.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date(deadline));
      return [];
    });
    const { executePlayerSchedulerJob } = await import('../src/playerScheduler');
    expect(await executePlayerSchedulerJob(job, { disableOnce: true })).toMatchObject({
      enabled: false,
      lastMessage: 'Срок действия задания истёк',
    });
    expect(mocks.updatePlayer).not.toHaveBeenCalled();
  });
});

describe('player scheduler expiry', () => {
  it('does not start playback when the deadline passes while playlist metadata loads', async () => {
    vi.setSystemTime(new Date('2026-11-14T13:59:59Z'));
    const job = makeJob({ action: 'load-playlist', playlistId: 2 });
    mocks.jobs.set(job.id, job);
    mocks.playlist.mockResolvedValue({ id: 2, name: 'Open day' });
    mocks.items.mockImplementation(async () => {
      vi.setSystemTime(new Date(deadline));
      return [{ id: 'clip' }];
    });
    const { executePlayerSchedulerJob } = await import('../src/playerScheduler');
    expect(await executePlayerSchedulerJob(job, { disableOnce: true })).toMatchObject({
      enabled: false,
    });
    expect(mocks.updatePlayer).not.toHaveBeenCalled();
  });

  it('disables at the exact deadline without changing playback, including a startup after expiry', async () => {
    const job = makeJob();
    mocks.jobs.set(job.id, job);
    const { executePlayerSchedulerJob } = await import('../src/playerScheduler');
    const expired = await executePlayerSchedulerJob(job, { disableOnce: true, expiryOnly: true });
    expect(expired).toMatchObject({ enabled: false, lastStatus: 'success', nextRunAt: undefined });
    expect(mocks.updatePlayer).not.toHaveBeenCalled();
    expect(mocks.stop).not.toHaveBeenCalled();
    vi.setSystemTime(new Date('2026-11-15T10:00:00Z'));
    await executePlayerSchedulerJob(job, { disableOnce: true });
    expect(mocks.updatePlayer).not.toHaveBeenCalled();
  });

  it('expires a missed deadline after restarting, without another matching cron occurrence', async () => {
    const job = makeJob();
    mocks.jobs.set(job.id, job);
    vi.setSystemTime(new Date('2026-11-15T10:03:01Z'));
    const { executePlayerSchedulerJob } = await import('../src/playerScheduler');
    expect(
      await executePlayerSchedulerJob(job, { disableOnce: true, expiryOnly: true }),
    ).toMatchObject({ enabled: false });
    expect(mocks.stop).not.toHaveBeenCalled();
  });

  it('ignores a legacy enabled stop flag at expiration', async () => {
    const job = { ...makeJob(), stopOnExpiry: true };
    mocks.jobs.set(job.id, job);
    const { executePlayerSchedulerJob } = await import('../src/playerScheduler');
    expect(await executePlayerSchedulerJob(job, { disableOnce: true })).toMatchObject({
      enabled: false,
    });
    expect(mocks.updatePlayer).not.toHaveBeenCalled();
  });

  it('never consumes manually disabled or deleted jobs', async () => {
    const job = makeJob();
    mocks.jobs.set(job.id, { ...job, enabled: false });
    const { executePlayerSchedulerJob } = await import('../src/playerScheduler');
    await executePlayerSchedulerJob(job, { disableOnce: true });
    mocks.jobs.delete(job.id);
    expect(await executePlayerSchedulerJob(job, { disableOnce: true })).toBeUndefined();
    expect(mocks.updatePlayer).not.toHaveBeenCalled();
  });

  it('rechecks deadlines when automatic and manual actions leave the queue', async () => {
    vi.setSystemTime(new Date('2026-11-14T13:59:59Z'));
    const job = makeJob();
    mocks.jobs.set(job.id, job);
    const { enqueueSchedulerJob } = await import('../src/schedulerQueue');
    const { executePlayerSchedulerJob, runSchedulerJob } = await import('../src/playerScheduler');
    let release!: () => void;
    const waiting = new Promise<void>(resolve => {
      release = resolve;
    });
    const first = enqueueSchedulerJob(() => waiting);
    const automatic = enqueueSchedulerJob(() =>
      executePlayerSchedulerJob(job, { disableOnce: true }),
    );
    const manual = runSchedulerJob(job.id);
    await Promise.resolve();
    vi.setSystemTime(new Date(deadline));
    release();
    await Promise.all([first, automatic, manual]);
    expect(mocks.updatePlayer).not.toHaveBeenCalled();
    expect(mocks.updatePlayer).not.toHaveBeenCalled();
  });

  it('does not execute a stale expiry after the user extends the deadline', async () => {
    const queued = makeJob();
    mocks.jobs.set(queued.id, { ...queued, expiresAt: '2026-11-15T14:00:00Z' });
    const { executePlayerSchedulerJob } = await import('../src/playerScheduler');
    expect(
      await executePlayerSchedulerJob(queued, { disableOnce: true, expiryOnly: true }),
    ).toMatchObject({ enabled: true });
    expect(mocks.updatePlayer).not.toHaveBeenCalled();
  });
});

describe('next run with an exclusive deadline', () => {
  it('shows an occurrence strictly before the deadline', () => {
    const job = makeJob();
    expect(getNextRunAt(job, new Date('2026-11-14T13:49:59Z'))).toBe('2026-11-14T13:50:00.000Z');
  });
  it('omits the occurrence at the deadline and all later occurrences', () => {
    expect(getNextRunAt(makeJob(), new Date('2026-11-14T13:59:59Z'))).toBeUndefined();
    expect(
      getNextRunAt(
        makeJob({ expiresAt: '2026-11-14T13:55:00Z' }),
        new Date('2026-11-14T13:50:00Z'),
      ),
    ).toBeUndefined();
    expect(getNextRunAt(makeJob(), new Date(deadline))).toBeUndefined();
  });
});
