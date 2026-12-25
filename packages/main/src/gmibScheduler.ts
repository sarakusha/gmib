import debugFactory from 'debug';

import type { Config } from '/@common/config';
import { DEFAULT_OVERHEAD_PROTECTION } from '/@common/config';
import type { GmibSchedulerJob, GmibSchedulerJobInput } from '/@common/scheduler';
import { getNextRunAt, getRunKey, isSchedulerJobExpired } from '/@common/scheduler';

import { getPage } from './page';
import { canRunLicensedGmibAction, licenseConfigDenied } from './licenseConfigPolicy';
import { getLicenseState } from './licenseState';
import {
  claimExpiredGmibSchedulerJob,
  createStoredSchedulerJob,
  deleteStoredSchedulerJob,
  getStoredGmibSchedulerJob,
  getStoredGmibSchedulerJobs,
  type StoredGmibSchedulerJob,
  updateStoredSchedulerJob,
  updateStoredSchedulerJobResult,
} from './schedulerStore';
import { getScreen, updateScreen } from './screen';
import { enqueueSchedulerJob } from './schedulerQueue';
import { updateTest } from './screenOutput';
import { broadcast } from './server';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:gmibScheduler`);

const withNextRunAt = (job: GmibSchedulerJob): GmibSchedulerJob => ({
  ...job,
  nextRunAt: getNextRunAt(job),
});

export const getGmibSchedulerJobs = async (): Promise<GmibSchedulerJob[]> =>
  (await getStoredGmibSchedulerJobs()).map(withNextRunAt);

export const createGmibSchedulerJob = async (
  input: GmibSchedulerJobInput,
): Promise<GmibSchedulerJob> => withNextRunAt(await createStoredSchedulerJob('gmib', input));

export const updateGmibSchedulerJob = (
  id: string,
  input: GmibSchedulerJobInput,
): Promise<GmibSchedulerJob | undefined> =>
  updateStoredSchedulerJob('gmib', id, input).then(job => job && withNextRunAt(job));

export const deleteGmibSchedulerJob = (id: string): Promise<boolean> =>
  deleteStoredSchedulerJob('gmib', id);

const setJobResult = (
  job: StoredGmibSchedulerJob,
  result: Pick<GmibSchedulerJob, 'lastRunAt' | 'lastRunKey' | 'lastStatus' | 'lastMessage'> &
    Partial<Pick<GmibSchedulerJob, 'enabled'>>,
): Promise<boolean> => updateStoredSchedulerJobResult('gmib', job, result);

const notifyJobResult = (job: GmibSchedulerJob): void => {
  broadcast({
    event: 'gmibScheduler',
    data: [
      {
        id: job.id,
        name: job.name,
        status: job.lastStatus,
        message: job.lastMessage,
      },
    ],
    all: true,
  });
};

const setConfig = async (
  update: (current: Config) => Config,
  checkDeadline: () => void,
): Promise<void> => {
  const { updateConfigStore } = await import('./nibus');
  checkDeadline();
  updateConfigStore(update);
};

class SchedulerExpiryError extends Error {}

const runJob = async (job: GmibSchedulerJob): Promise<void> => {
  const checkDeadline = (): void => {
    if (isSchedulerJobExpired(job)) throw new SchedulerExpiryError('Срок действия задания истёк');
  };
  switch (job.action) {
    case 'show-test': {
      if (job.screenId == null) throw new Error('Экран не выбран');
      if (!job.testId) throw new Error('Тест не выбран');
      const page = await getPage(job.testId);
      if (!page) throw new Error(`Тест ${job.testId} не найден`);
      const screen = await getScreen(job.screenId);
      if (!screen) throw new Error(`Экран ${job.screenId} не найден`);
      const nextScreen = { ...screen, test: job.testId };
      checkDeadline();
      await updateScreen(nextScreen);
      await updateTest(nextScreen, true);
      broadcast({ event: 'screen', all: true });
      break;
    }
    case 'hide-test': {
      if (job.screenId == null) throw new Error('Экран не выбран');
      const screen = await getScreen(job.screenId);
      if (!screen) throw new Error(`Экран ${job.screenId} не найден`);
      const nextScreen = { ...screen, test: undefined };
      checkDeadline();
      await updateScreen(nextScreen);
      await updateTest(nextScreen, true);
      broadcast({ event: 'screen', all: true });
      break;
    }
    case 'set-brightness':
      if (typeof job.brightness !== 'number') throw new Error('Яркость не задана');
      await setConfig(
        current => ({
          ...current,
          brightness: job.brightness ?? current.brightness,
        }),
        checkDeadline,
      );
      break;
    case 'set-autobrightness':
      if (typeof job.enabledValue !== 'boolean') throw new Error('Состояние автояркости не задано');
      await setConfig(
        current => ({ ...current, autobrightness: Boolean(job.enabledValue) }),
        checkDeadline,
      );
      break;
    case 'set-overheat-protection':
      if (typeof job.enabledValue !== 'boolean') {
        throw new Error('Состояние защиты от перегрева не задано');
      }
      await setConfig(
        current => ({
          ...current,
          overheatProtection: {
            ...(current.overheatProtection ?? DEFAULT_OVERHEAD_PROTECTION),
            enabled: Boolean(job.enabledValue),
          },
        }),
        checkDeadline,
      );
      break;
    default:
      break;
  }
};

const expireJob = async (job: StoredGmibSchedulerJob): Promise<GmibSchedulerJob | undefined> => {
  const claimed = await claimExpiredGmibSchedulerJob(job);
  const current = await getStoredGmibSchedulerJob(job.id);
  if (claimed && current) notifyJobResult(current);
  return current && withNextRunAt(current);
};

export const executeGmibSchedulerJob = async (
  queuedJob: GmibSchedulerJob,
  options: { disableOnce: boolean; expiryOnly?: boolean },
): Promise<GmibSchedulerJob | undefined> => {
  const job = await getStoredGmibSchedulerJob(queuedJob.id);
  if (!job) return undefined;
  if (!job.enabled) return withNextRunAt(job);
  if (isSchedulerJobExpired(job)) return expireJob(job);
  if (options.expiryOnly) return withNextRunAt(job);
  if (
    options.disableOnce &&
    (job.kind !== queuedJob.kind ||
      job.runAt !== queuedJob.runAt ||
      JSON.stringify(job.cron) !== JSON.stringify(queuedJob.cron))
  )
    return withNextRunAt(job);
  if (!canRunLicensedGmibAction(job.action, getLicenseState().status === 'active')) {
    throw licenseConfigDenied();
  }
  const now = new Date();
  const lastRunAt = now.toISOString();
  const lastRunKey = getRunKey(now);
  try {
    await runJob(job);
    const nextJob = {
      ...job,
      lastRunAt,
      lastRunKey,
      lastStatus: 'success' as const,
      lastMessage: `Задание "${job.name}" выполнено`,
      ...(options.disableOnce && job.kind === 'once' ? { enabled: false } : {}),
    };
    await setJobResult(job, nextJob);
    notifyJobResult(nextJob);
    return withNextRunAt(nextJob);
  } catch (error) {
    if (error instanceof SchedulerExpiryError) {
      const current = await getStoredGmibSchedulerJob(job.id);
      return current?.enabled && isSchedulerJobExpired(current)
        ? expireJob(current)
        : current && withNextRunAt(current);
    }
    const message = error instanceof Error ? error.message : String(error);
    debug(`error while run job ${job.name}: ${message}`);
    const nextJob = {
      ...job,
      lastRunAt,
      lastRunKey,
      lastStatus: 'error' as const,
      lastMessage: message,
      ...(options.disableOnce && job.kind === 'once' ? { enabled: false } : {}),
    };
    await setJobResult(job, nextJob);
    notifyJobResult(nextJob);
    return withNextRunAt(nextJob);
  }
};

export const runGmibSchedulerJob = async (id: string): Promise<GmibSchedulerJob | undefined> => {
  const job = await getStoredGmibSchedulerJob(id);
  if (!job) return undefined;
  return enqueueSchedulerJob(() => executeGmibSchedulerJob(job, { disableOnce: false }));
};
