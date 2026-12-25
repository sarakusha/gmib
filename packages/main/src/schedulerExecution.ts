import { isDeepStrictEqual } from 'node:util';

import debugFactory from 'debug';
import log from 'electron-log';

import {
  getNextRunAt,
  getRunKey,
  type GmibSchedulerJob,
  isSchedulerJobExpired,
  type PlayerSchedulerJob,
  type SchedulerJobBase,
} from '/@common/scheduler';
import {
  scheduleRevision,
  type ScheduleVersion,
  updateStoredSchedulerJobResult,
} from './schedulerStore';

export class SchedulerExpiryError extends Error {}

export const withNextRunAt = <T extends SchedulerJobBase>(job: T): T => ({
  ...job,
  nextRunAt: getNextRunAt(job),
});

type Job = PlayerSchedulerJob | GmibSchedulerJob;
type RunStatus = 'success' | 'error';

function sameSchedule(queued: Job & Partial<ScheduleVersion>, current: Job & ScheduleVersion) {
  const revision = queued[scheduleRevision];
  if (revision !== undefined && revision !== current[scheduleRevision]) return false;
  return (
    queued.kind === current.kind &&
    (queued.kind === 'once'
      ? queued.runAt === current.runAt
      : isDeepStrictEqual(queued.cron, current.cron))
  );
}

type Executor<T extends Job> = {
  scope: 'player' | 'gmib';
  getJob: (id: string) => Promise<(T & ScheduleVersion) | undefined>;
  claimExpired: (job: T & ScheduleVersion) => Promise<boolean>;
  checkAccess?: (job: T) => void;
  runJob: (job: T) => Promise<string | void>;
  notifyJobResult: (job: T) => void;
};

export function createSchedulerExecutor<T extends Job>({
  scope,
  getJob,
  claimExpired,
  checkAccess,
  runJob,
  notifyJobResult,
}: Executor<T>) {
  const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:${scope}Scheduler`);

  return async (
    queuedJob: T & Partial<ScheduleVersion>,
    options: { disableOnce: boolean; expiryOnly?: boolean; scheduledRunKey?: string },
  ): Promise<T | undefined> => {
    // An automatic occurrence belongs to the schedule that put it in the queue.
    const job = await getJob(queuedJob.id);
    if (!job) return undefined;
    if (!job.enabled) return withNextRunAt(job);
    if (options.disableOnce && !sameSchedule(queuedJob, job)) return withNextRunAt(job);

    const now = new Date();
    const finish = async (saved: boolean, status: RunStatus | 'expired', message?: string) => {
      // The operator may have edited or deleted the job even after the conditional UPDATE.
      const current = await getJob(job.id);
      if (
        saved &&
        current &&
        sameSchedule(job, current) &&
        (status !== 'expired' || (!current.enabled && current.expiresAt === job.expiresAt))
      ) {
        notifyJobResult(current);
      } else {
        log.info(
          `[${scope}Scheduler] Ignored stale result for ${job.id} (${job.name}), started ${now.toISOString()}: ${status}${message ? ' ' + message : ''}`,
        );
      }
      return current && withNextRunAt(current);
    };
    const expire = async () => finish(await claimExpired(job), 'expired', job.expiresAt);
    if (isSchedulerJobExpired(job, now)) return expire();
    if (options.expiryOnly) return withNextRunAt(job);
    checkAccess?.(job);

    let lastStatus: RunStatus;
    let lastMessage: string | undefined;
    try {
      lastMessage = (await runJob(job)) ?? undefined;
      lastStatus = 'success';
    } catch (error) {
      if (error instanceof SchedulerExpiryError) return expire();
      lastStatus = 'error';
      lastMessage = error instanceof Error ? error.message : String(error);
      debug(`error while run job ${job.name}: ${lastMessage}`);
    }

    const saved = await updateStoredSchedulerJobResult(scope, job, {
      lastRunAt: now.toISOString(),
      lastRunKey: options.scheduledRunKey ?? getRunKey(now),
      lastStatus,
      lastMessage,
      ...(options.disableOnce && job.kind === 'once' ? { enabled: false } : {}),
    });
    return finish(saved, lastStatus, lastMessage);
  };
}
