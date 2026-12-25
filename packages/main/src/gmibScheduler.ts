import type { Config } from '/@common/config';
import { DEFAULT_OVERHEAD_PROTECTION } from '/@common/config';
import type { GmibSchedulerJob, GmibSchedulerJobInput } from '/@common/scheduler';
import { isSchedulerJobExpired } from '/@common/scheduler';

import { getPage } from './page';
import { canRunLicensedGmibAction, licenseConfigDenied } from './licenseConfigPolicy';
import { getLicenseState } from './licenseState';
import {
  claimExpiredGmibSchedulerJob,
  createStoredSchedulerJob,
  deleteStoredSchedulerJob,
  getStoredGmibSchedulerJob,
  getStoredGmibSchedulerJobs,
  updateStoredSchedulerJob,
} from './schedulerStore';
import { getScreen, updateScreen } from './screen';
import { createSchedulerExecutor, SchedulerExpiryError, withNextRunAt } from './schedulerExecution';
import { enqueueSchedulerJob } from './schedulerQueue';
import { updateTest } from './screenOutput';
import { broadcast } from './server';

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

export const executeGmibSchedulerJob = createSchedulerExecutor<GmibSchedulerJob>({
  scope: 'gmib',
  getJob: getStoredGmibSchedulerJob,
  claimExpired: claimExpiredGmibSchedulerJob,
  checkAccess(job) {
    if (!canRunLicensedGmibAction(job.action, getLicenseState().status === 'active')) {
      throw licenseConfigDenied();
    }
  },
  runJob,
  notifyJobResult,
});

export const runGmibSchedulerJob = async (id: string): Promise<GmibSchedulerJob | undefined> => {
  const job = await getStoredGmibSchedulerJob(id);
  if (!job) return undefined;
  return enqueueSchedulerJob(() => executeGmibSchedulerJob(job, { disableOnce: false }));
};
