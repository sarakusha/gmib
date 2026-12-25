import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultCron, getRunKey, type PlayerSchedulerJob } from '/@common/scheduler';

const mocks = vi.hoisted(() => ({
  licenseStatus: 'active',
  ready: Promise.resolve() as Promise<void>,
  onClose: vi.fn(),
  gmibJobs: vi.fn(),
  playerJobs: vi.fn(),
  executeGmib: vi.fn(),
  executePlayer: vi.fn(),
  saveResult: vi.fn(),
  revision: Symbol('revision'),
  debug: vi.fn(),
}));
vi.mock('../src/licenseState', () => ({
  getLicenseState: () => ({ status: mocks.licenseStatus }),
}));
vi.mock('../src/db', () => ({
  get dbReady() {
    return mocks.ready;
  },
  onBeforeDatabaseClose: mocks.onClose,
}));
vi.mock('../src/schedulerStore', () => ({
  scheduleRevision: mocks.revision,
  updateStoredSchedulerJobResult: mocks.saveResult,
  getStoredGmibSchedulerJobs: mocks.gmibJobs,
  getStoredPlayerSchedulerJobs: mocks.playerJobs,
}));
vi.mock('../src/gmibScheduler', () => ({ executeGmibSchedulerJob: mocks.executeGmib }));
vi.mock('../src/playerScheduler', () => ({ executePlayerSchedulerJob: mocks.executePlayer }));
vi.mock('debug', () => ({ default: () => mocks.debug }));
vi.mock('electron-log', () => ({ default: { info: vi.fn() } }));
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const job = (id: string) => ({
  id,
  enabled: true,
  kind: 'once',
  runAt: '2020-01-01T00:00:00Z',
  priority: 0,
  name: id,
  action: 'hide-test',
});

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.licenseStatus = 'active';
  mocks.ready = Promise.resolve();
  mocks.gmibJobs.mockReset().mockResolvedValue([]);
  mocks.playerJobs.mockReset().mockResolvedValue([]);
  mocks.executeGmib.mockReset().mockImplementation(async value => value);
  mocks.executePlayer.mockReset().mockImplementation(async value => value);
});
afterEach(() => vi.useRealTimers());

describe('scheduler database shutdown lifecycle', () => {
  it('records the queued cron occurrence even when the action starts in the following second', async () => {
    const { enqueueSchedulerJob } = await import('../src/schedulerQueue');
    const { createSchedulerExecutor } = await import('../src/schedulerExecution');
    const { scheduleRevision } = await import('../src/schedulerStore');
    const { startScheduler, stopScheduler } = await import('../src/scheduler');
    const cron = defaultCron();
    cron.minutes.mode = 'all';
    cron.seconds.mode = 'all';
    const current: PlayerSchedulerJob & { [scheduleRevision]: string } = {
      ...job('player'),
      kind: 'cron',
      cron,
      playerId: 1,
      action: 'play',
      [scheduleRevision]: '1',
    };
    mocks.playerJobs.mockResolvedValue([current]);
    mocks.saveResult.mockImplementation(async (_scope, _job, result) => {
      Object.assign(current, result);
      return true;
    });
    const runJob = vi.fn().mockResolvedValue(undefined);
    mocks.executePlayer.mockImplementation(
      createSchedulerExecutor({
        scope: 'player',
        getJob: async () => current,
        runJob,
        claimExpired: vi.fn(),
        notifyJobResult: vi.fn(),
      }),
    );
    const first = new Date(2026, 0, 1, 0, 0, 0, 100);
    vi.setSystemTime(first);
    const gate = deferred<void>();
    void enqueueSchedulerJob(() => gate.promise);
    startScheduler();
    await vi.advanceTimersByTimeAsync(0);
    // The queue is released at :01.020, before the next timer tick at :01.100.
    await vi.advanceTimersByTimeAsync(920);
    gate.resolve();
    await enqueueSchedulerJob(async () => {});
    expect(current.lastRunKey).toBe(getRunKey(first));
    expect(current.lastRunAt).toBe(new Date(first.getTime() + 920).toISOString());
    await vi.advanceTimersByTimeAsync(80);
    expect(runJob).toHaveBeenCalledTimes(2);
    expect(current.lastRunKey).toBe(getRunKey(new Date(first.getTime() + 1000)));
    await stopScheduler();
  });

  it('queues expired GMIB tasks on startup without matching cron or an active license', async () => {
    mocks.licenseStatus = 'expired';
    mocks.gmibJobs.mockResolvedValue([
      {
        ...job('expired-gmib'),
        kind: 'cron',
        expiresAt: '2020-01-01T00:00:00Z',
        action: 'set-overheat-protection',
      },
    ]);
    const { startScheduler, stopScheduler } = await import('../src/scheduler');
    startScheduler();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.executeGmib).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'expired-gmib' }),
      {
        disableOnce: true,
        expiryOnly: true,
      },
    );
    await stopScheduler();
  });

  it('queues expired player tasks on startup even when their cron does not match', async () => {
    const expiresAt = '2020-01-01T00:00:00Z';
    mocks.playerJobs.mockResolvedValue([
      { ...job('expired'), kind: 'cron', expiresAt, playerId: 1, action: 'play' },
    ]);
    const { startScheduler, stopScheduler } = await import('../src/scheduler');
    startScheduler();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.executePlayer).toHaveBeenCalledWith(expect.objectContaining({ id: 'expired' }), {
      disableOnce: true,
      expiryOnly: true,
    });
    await stopScheduler();
  });

  it('keeps base jobs running without consuming player jobs while the license is inactive', async () => {
    mocks.licenseStatus = 'expired';
    mocks.gmibJobs.mockResolvedValue([job('base')]);
    mocks.playerJobs.mockResolvedValue([job('player')]);
    const { startScheduler, stopScheduler } = await import('../src/scheduler');
    startScheduler();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.executeGmib).toHaveBeenCalledOnce();
    expect(mocks.executePlayer).not.toHaveBeenCalled();
    mocks.licenseStatus = 'active';
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.executePlayer).toHaveBeenCalledOnce();
    await stopScheduler();
  });

  it('keeps paid GMIB jobs pending while running base jobs, then resumes them after renewal', async () => {
    mocks.licenseStatus = 'expired';
    mocks.gmibJobs.mockResolvedValue([
      job('base'),
      { ...job('auto'), action: 'set-autobrightness' },
      { ...job('protection'), action: 'set-overheat-protection' },
    ]);
    const { startScheduler, stopScheduler } = await import('../src/scheduler');
    startScheduler();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.executeGmib.mock.calls.map(([value]) => value.id)).toEqual(['base']);
    mocks.licenseStatus = 'active';
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.executeGmib.mock.calls.map(([value]) => value.id)).toContain('auto');
    expect(mocks.executeGmib.mock.calls.map(([value]) => value.id)).toContain('protection');
    await stopScheduler();
  });

  it('does not start a late timer after shutdown while dbReady is pending', async () => {
    const ready = deferred<void>();
    mocks.ready = ready.promise;
    const { startScheduler } = await import('../src/scheduler');
    startScheduler();
    startScheduler();
    await mocks.onClose.mock.calls[0][0]();
    ready.resolve();
    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.gmibJobs).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    startScheduler();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.gmibJobs).not.toHaveBeenCalled();
  });

  it('starts only once and stops all future database polling', async () => {
    const { startScheduler, stopScheduler } = await import('../src/scheduler');
    startScheduler();
    startScheduler();
    await vi.advanceTimersByTimeAsync(2500);
    expect(mocks.gmibJobs).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(1);
    await stopScheduler();
    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.gmibJobs).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for an in-flight query but never schedules its results after stopping', async () => {
    const rows = deferred<unknown[]>();
    mocks.gmibJobs.mockReturnValue(rows.promise);
    const { startScheduler, stopScheduler } = await import('../src/scheduler');
    startScheduler();
    await vi.advanceTimersByTimeAsync(0);
    let finished = false;
    const stop = stopScheduler().then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(finished).toBe(false);
    rows.resolve([job('late')]);
    await stop;
    expect(mocks.executeGmib).not.toHaveBeenCalled();
  });

  it('lets a running job persist its result and cancels queued jobs before closing SQL', async () => {
    const running = deferred<void>();
    mocks.gmibJobs.mockResolvedValue([job('first'), job('second')]);
    mocks.executeGmib.mockImplementation(async value => {
      await running.promise;
      return value;
    });
    const { startScheduler, stopScheduler } = await import('../src/scheduler');
    startScheduler();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.executeGmib).toHaveBeenCalledTimes(1);
    let finished = false;
    const stop = stopScheduler().then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(finished).toBe(false);
    running.resolve();
    await stop;
    expect(mocks.executeGmib).toHaveBeenCalledTimes(1);
    const { enqueueSchedulerJob } = await import('../src/schedulerQueue');
    await expect(enqueueSchedulerJob(async () => 1)).rejects.toThrow('Scheduler is stopping');
  });

  it('handles read and initialization failures without unhandled rejections', async () => {
    mocks.gmibJobs.mockRejectedValueOnce(new Error('read failed'));
    const { startScheduler, stopScheduler } = await import('../src/scheduler');
    startScheduler();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.debug).toHaveBeenCalledWith(expect.stringContaining('read failed'));
    expect(mocks.gmibJobs).toHaveBeenCalledTimes(2);
    await stopScheduler();
    vi.resetModules();
    const ready = deferred<void>();
    mocks.ready = ready.promise;
    const next = await import('../src/scheduler');
    next.startScheduler();
    ready.reject(new Error('init failed'));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.debug).toHaveBeenCalledWith(expect.stringContaining('init failed'));
    expect(vi.getTimerCount()).toBe(0);
    await next.stopScheduler();
  });
});
