import debugFactory from 'debug';

import type { GmibSchedulerJob, PlayerSchedulerJob, SchedulerJobBase } from '/@common/scheduler';
import { getRunKey, isSchedulerJobExpired, matchesCron } from '/@common/scheduler';

import { dbReady, onBeforeDatabaseClose } from './db';
import { getLicenseState } from './licenseState';
import { canRunLicensedGmibAction } from './licenseConfigPolicy';
import { executeGmibSchedulerJob } from './gmibScheduler';
import { executePlayerSchedulerJob } from './playerScheduler';
import { enqueueSchedulerJob, stopSchedulerQueue } from './schedulerQueue';
import { compareSchedulerOrder } from './schedulerOrder';
import { getStoredGmibSchedulerJobs, getStoredPlayerSchedulerJobs } from './schedulerStore';

type DueJob =
  | {
      scope: 'gmib';
      job: GmibSchedulerJob;
      scheduledAt: number;
      occurrenceKey: string;
      expiryOnly?: boolean;
    }
  | {
      scope: 'player';
      job: PlayerSchedulerJob;
      scheduledAt: number;
      occurrenceKey: string;
      expiryOnly?: boolean;
    };

const getScheduledAt = (job: SchedulerJobBase, now: Date, runKey: string): number | undefined => {
  if (!job.enabled) return undefined;
  if (job.kind === 'once') {
    if (!job.runAt) return undefined;
    const scheduledAt = new Date(job.runAt).getTime();
    return Number.isNaN(scheduledAt) || scheduledAt > now.getTime() ? undefined : scheduledAt;
  }
  return job.cron && job.lastRunKey !== runKey && matchesCron(job.cron, now)
    ? Math.floor(now.getTime() / 1000) * 1000
    : undefined;
};

const executeDueJobs = async (): Promise<void> => {
  const now = new Date();
  const runKey = getRunKey(now);
  const [gmibJobs, playerJobs] = await Promise.all([
    getStoredGmibSchedulerJobs(),
    getStoredPlayerSchedulerJobs(),
  ]);
  if (stopped) return;
  const dueJobs: DueJob[] = [];

  for (const job of gmibJobs) {
    if (job.enabled && isSchedulerJobExpired(job, now)) {
      dueJobs.push({
        scope: 'gmib',
        job,
        scheduledAt: new Date(job.expiresAt!).getTime(),
        occurrenceKey: `gmib:${job.id}:expiry:${job.expiresAt}`,
        expiryOnly: true,
      });
      continue;
    }
    if (!canRunLicensedGmibAction(job.action, getLicenseState().status === 'active')) continue;
    const scheduledAt = getScheduledAt(job, now, runKey);
    if (scheduledAt !== undefined) {
      const occurrenceKey = `gmib:${job.id}:${job.kind === 'once' ? job.runAt : runKey}`;
      dueJobs.push({ scope: 'gmib', job, scheduledAt, occurrenceKey });
    }
  }
  for (const job of playerJobs) {
    // Preserve pending player jobs while only the base runtime is available.
    if (getLicenseState().status !== 'active') continue;
    if (job.enabled && isSchedulerJobExpired(job, now)) {
      dueJobs.push({
        scope: 'player',
        job,
        scheduledAt: new Date(job.expiresAt!).getTime(),
        occurrenceKey: `player:${job.id}:expiry:${job.expiresAt}`,
        expiryOnly: true,
      });
      continue;
    }
    const scheduledAt = getScheduledAt(job, now, runKey);
    if (scheduledAt !== undefined) {
      const occurrenceKey = `player:${job.id}:${job.kind === 'once' ? job.runAt : runKey}`;
      dueJobs.push({ scope: 'player', job, scheduledAt, occurrenceKey });
    }
  }

  for (const item of dueJobs.sort(compareSchedulerOrder)) {
    if (queuedOccurrences.has(item.occurrenceKey)) continue;
    queuedOccurrences.add(item.occurrenceKey);
    const options = {
      disableOnce: true,
      expiryOnly: item.expiryOnly,
      scheduledRunKey: item.job.kind === 'cron' && !item.expiryOnly ? runKey : undefined,
    };
    let execution: Promise<GmibSchedulerJob | PlayerSchedulerJob | undefined>;
    if (item.scope === 'gmib') {
      execution = enqueueSchedulerJob(() => executeGmibSchedulerJob(item.job, options));
    } else {
      execution = enqueueSchedulerJob(() => executePlayerSchedulerJob(item.job, options));
    }
    void execution.then(
      () => queuedOccurrences.delete(item.occurrenceKey),
      () => queuedOccurrences.delete(item.occurrenceKey),
    );
  }
};

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:scheduler`);
let timer: NodeJS.Timeout | undefined;
let checking: Promise<void> | undefined;
let started = false;
let stopped = false;
const queuedOccurrences = new Set<string>();

const checkDueJobs = (): Promise<void> => {
  if (checking) return checking;
  if (stopped) return Promise.resolve();
  checking = executeDueJobs()
    .catch(error => {
      debug(
        `Failed to check scheduled jobs: ${error instanceof Error ? error.message : String(error)}`,
      );
    })
    .finally(() => {
      checking = undefined;
    });
  return checking;
};

export const stopScheduler = async (): Promise<void> => {
  stopped = true;
  if (timer) clearInterval(timer);
  timer = undefined;
  // Reject queued jobs immediately; a running job may still need to write its result.
  await Promise.all([checking, stopSchedulerQueue()]);
};

onBeforeDatabaseClose(stopScheduler);

export const startScheduler = (): void => {
  if (started || stopped) return;
  started = true;
  void dbReady
    .then(() => {
      if (stopped) return;
      timer = setInterval(() => void checkDueJobs(), 1000);
      timer.unref();
      void checkDueJobs();
    })
    .catch(error => {
      debug(`Failed to start scheduler: ${error instanceof Error ? error.message : String(error)}`);
    });
};
