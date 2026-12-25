import { isDeepStrictEqual } from 'node:util';

import type {
  CronSchedule,
  GmibSchedulerAction,
  GmibSchedulerJob,
  GmibSchedulerJobInput,
  PlayerSchedulerAction,
  PlayerSchedulerJob,
  PlayerSchedulerJobInput,
  ScheduleKind,
  SchedulerStatus,
} from '/@common/scheduler';
import { getCronSelectionError, normalizeSelected } from '/@common/scheduler';

import { promisifyAll, promisifyGet, promisifyRun, removeNull } from './db';

import type { NullableOptional } from '/@common/helpers';

// Keep the revision on the execution snapshot, outside the JSON API.
export const scheduleRevision = Symbol('scheduleRevision');
export type ScheduleVersion = { [scheduleRevision]: string };
type StoredPlayerSchedulerJob = PlayerSchedulerJob & ScheduleVersion;
type StoredGmibSchedulerJob = GmibSchedulerJob & ScheduleVersion;
type SchedulerScope = 'player' | 'gmib';
type StoredSchedulerJob = StoredPlayerSchedulerJob | StoredGmibSchedulerJob;
type StoredSchedulerJobInput = PlayerSchedulerJobInput | GmibSchedulerJobInput;
type SchedulerJobRow = {
  id: string;
  scope: SchedulerScope;
  scheduleRevision: string;
  kind: ScheduleKind;
  name: string;
  runAt?: string;
  cron?: string;
  enabled: number;
  priority: number;
  lastRunAt?: string;
  lastRunKey?: string;
  lastStatus?: SchedulerStatus;
  lastMessage?: string;
  action: PlayerSchedulerAction | GmibSchedulerAction;
  playerId?: number;
  playlistId?: number;
  itemNumber?: number;
  repeatCount?: number;
  completionAction?: 'stop' | 'hide';
  expiresAt?: string;
  stopOnExpiry?: number;
  hideOutputOnStop?: number;
  outputAll?: number;
  screenId?: number;
  testId?: string;
  brightness?: number;
  enabledValue?: number;
};

const createId = (): string => crypto.randomUUID();

const parseCron = (value?: string): CronSchedule | undefined => {
  if (!value) return undefined;
  try {
    const cron = JSON.parse(value) as Partial<CronSchedule>;
    if (!cron.minutes || !cron.hours || !cron.days || !cron.months || !cron.weekdays) {
      return undefined;
    }
    return {
      ...cron,
      seconds: cron.seconds ?? { mode: 'select', every: 1, selected: [0] },
    } as CronSchedule;
  } catch {
    return undefined;
  }
};

const sanitizeCron = (cron: CronSchedule | undefined): CronSchedule | undefined =>
  cron
    ? {
        seconds: {
          ...(cron.seconds ?? { mode: 'select', every: 1, selected: [0] }),
          selected: normalizeSelected(cron.seconds?.selected ?? [0]),
        },
        minutes: {
          ...cron.minutes,
          selected: normalizeSelected(cron.minutes.selected),
        },
        hours: {
          ...cron.hours,
          selected: normalizeSelected(cron.hours.selected),
        },
        days: {
          ...cron.days,
          selected: normalizeSelected(cron.days.selected),
        },
        months: {
          ...cron.months,
          selected: normalizeSelected(cron.months.selected),
        },
        weekdays: {
          ...cron.weekdays,
          selected: normalizeSelected(cron.weekdays.selected),
        },
      }
    : undefined;

const isFinitePlaylistJob = (job: StoredSchedulerJob): job is StoredPlayerSchedulerJob =>
  job.action === 'play-playlist-times';

export class SchedulerValidationError extends TypeError {}

const sanitizeJob = <T extends StoredSchedulerJob>(job: T): T => {
  if (job.kind === 'cron' && job.cron) {
    const error = getCronSelectionError(job.cron);
    if (error) throw new SchedulerValidationError(error);
  }
  if (
    job.action === 'play-item' &&
    job.itemNumber != null &&
    (!Number.isSafeInteger(job.itemNumber) || job.itemNumber < 1)
  )
    throw new SchedulerValidationError('Номер ролика должен быть целым числом от 1');
  if (isFinitePlaylistJob(job)) {
    const finite = job;
    if (
      !Number.isSafeInteger(finite.playlistId) ||
      finite.playlistId! < 1 ||
      !Number.isSafeInteger(finite.repeatCount) ||
      finite.repeatCount! < 1 ||
      !['stop', 'hide'].includes(finite.completionAction ?? '')
    )
      throw new SchedulerValidationError(
        'Укажите плейлист, целое число повторов больше нуля и действие завершения',
      );
  }
  if (job.expiresAt != null && typeof job.expiresAt !== 'string')
    throw new SchedulerValidationError('Некорректная дата окончания задания');
  if (job.expiresAt && (job.kind !== 'cron' || !Number.isFinite(Date.parse(job.expiresAt))))
    throw new SchedulerValidationError('Укажите корректную дату окончания повторяющегося задания');
  // Ignore the retired flag, including values sent by older clients.
  const {
    nextRunAt: _,
    stopOnExpiry: _legacyStop,
    ...storedJob
  } = job as T & {
    stopOnExpiry?: unknown;
  };
  const nextJob = {
    ...storedJob,
    expiresAt: job.expiresAt || undefined,
    priority: Number.isFinite(storedJob.priority) ? Math.trunc(storedJob.priority) : 0,
    cron: sanitizeCron(storedJob.cron),
  };

  if ('brightness' in nextJob && typeof nextJob.brightness === 'number') {
    return {
      ...nextJob,
      brightness: Math.round(Math.max(Math.min(nextJob.brightness, 100), 0)),
    } as T;
  }

  return nextJob as T;
};

const toBoolean = (value: unknown): boolean | undefined =>
  typeof value === 'number' ? Boolean(value) : undefined;

const toSchedulerJob = (result: NullableOptional): StoredSchedulerJob => {
  const row = removeNull(result as NullableOptional<SchedulerJobRow>);
  const base = {
    id: row.id,
    [scheduleRevision]: row.scheduleRevision,
    kind: row.kind,
    name: row.name,
    runAt: row.runAt,
    expiresAt: row.expiresAt,
    cron: parseCron(row.cron),
    enabled: Boolean(row.enabled),
    priority: row.priority ?? 0,
    lastRunAt: row.lastRunAt,
    lastRunKey: row.lastRunKey,
    lastStatus: row.lastStatus,
    lastMessage: row.lastMessage,
    action: row.action,
  };

  if (row.scope === 'player') {
    return {
      ...base,
      playerId: row.playerId,
      playlistId: row.playlistId,
      itemNumber: row.itemNumber,
      repeatCount: row.repeatCount,
      completionAction: row.completionAction,
      hideOutputOnStop: toBoolean(row.hideOutputOnStop),
      outputAll: toBoolean(row.outputAll),
    } as StoredPlayerSchedulerJob;
  }

  return {
    ...base,
    screenId: row.screenId,
    testId: row.testId,
    brightness: row.brightness,
    enabledValue: toBoolean(row.enabledValue),
  } as StoredGmibSchedulerJob;
};

const encodeSchedulerJob = (scope: SchedulerScope, job: StoredSchedulerJob) => ({
  $id: job.id,
  $scope: scope,
  $scheduleRevision: job[scheduleRevision],
  $kind: job.kind,
  $name: job.name,
  $runAt: job.runAt ?? null,
  $cron: job.cron ? JSON.stringify(job.cron) : null,
  $enabled: job.enabled ? 1 : 0,
  $priority: job.priority,
  $lastRunAt: job.lastRunAt ?? null,
  $lastRunKey: job.lastRunKey ?? null,
  $lastStatus: job.lastStatus ?? null,
  $lastMessage: job.lastMessage ?? null,
  $action: job.action,
  $playerId: 'playerId' in job ? job.playerId : null,
  $playlistId: 'playlistId' in job ? (job.playlistId ?? null) : null,
  $repeatCount: 'repeatCount' in job ? (job.repeatCount ?? null) : null,
  $completionAction: 'completionAction' in job ? (job.completionAction ?? null) : null,
  $expiresAt: 'expiresAt' in job ? (job.expiresAt ?? null) : null,
  // Retain the legacy SQLite column, but never persist its previous behavior.
  $stopOnExpiry: null,
  $itemNumber: 'itemNumber' in job ? (job.itemNumber ?? null) : null,
  $hideOutputOnStop:
    'hideOutputOnStop' in job && job.hideOutputOnStop != null
      ? job.hideOutputOnStop
        ? 1
        : 0
      : null,
  $outputAll: 'outputAll' in job && job.outputAll != null ? (job.outputAll ? 1 : 0) : null,
  $screenId: 'screenId' in job ? (job.screenId ?? null) : null,
  $testId: 'testId' in job ? (job.testId ?? null) : null,
  $brightness: 'brightness' in job ? (job.brightness ?? null) : null,
  $enabledValue:
    'enabledValue' in job && job.enabledValue != null ? (job.enabledValue ? 1 : 0) : null,
});

const getSchedulerJobsByScope = promisifyAll(
  'SELECT * FROM schedulerJob WHERE scope = ? ORDER BY rowid',
  (scope: SchedulerScope) => scope,
  toSchedulerJob,
);

const getSchedulerJobById = promisifyGet(
  'SELECT * FROM schedulerJob WHERE id = ? AND scope = ? LIMIT 1',
  (id: string, scope: SchedulerScope) => [id, scope],
  toSchedulerJob,
);

const insertSchedulerJob = promisifyRun(
  `INSERT INTO schedulerJob (
    id,
    scope,
    scheduleRevision,
    kind,
    name,
    runAt,
    cron,
    enabled,
    priority,
    lastRunAt,
    lastRunKey,
    lastStatus,
    lastMessage,
    action,
    playerId,
    playlistId,
    itemNumber,
    repeatCount,
    completionAction,
    expiresAt,
    stopOnExpiry,
    hideOutputOnStop,
    outputAll,
    screenId,
    testId,
    brightness,
    enabledValue
  ) VALUES (
    $id,
    $scope,
    $scheduleRevision,
    $kind,
    $name,
    $runAt,
    $cron,
    $enabled,
    $priority,
    $lastRunAt,
    $lastRunKey,
    $lastStatus,
    $lastMessage,
    $action,
    $playerId,
    $playlistId,
    $itemNumber,
    $repeatCount,
    $completionAction,
    $expiresAt,
    $stopOnExpiry,
    $hideOutputOnStop,
    $outputAll,
    $screenId,
    $testId,
    $brightness,
    $enabledValue
  )`,
  encodeSchedulerJob,
);

const updateSchedulerJobRow = promisifyRun(
  `UPDATE schedulerJob
  SET scheduleRevision = $scheduleRevision,
      kind = $kind,
      name = $name,
      runAt = $runAt,
      cron = $cron,
      enabled = CASE WHEN $writeEnabled THEN $enabled ELSE enabled END,
      priority = $priority,
      lastRunAt = CASE WHEN $rescheduled THEN $lastRunAt ELSE lastRunAt END,
      lastRunKey = CASE WHEN $rescheduled THEN $lastRunKey ELSE lastRunKey END,
      lastStatus = CASE WHEN $rescheduled THEN $lastStatus ELSE lastStatus END,
      lastMessage = CASE WHEN $rescheduled THEN $lastMessage ELSE lastMessage END,
      action = $action,
      playerId = $playerId,
      playlistId = $playlistId,
      itemNumber = $itemNumber,
      repeatCount = $repeatCount,
      completionAction = $completionAction,
      expiresAt = $expiresAt,
      stopOnExpiry = $stopOnExpiry,
      hideOutputOnStop = $hideOutputOnStop,
      outputAll = $outputAll,
      screenId = $screenId,
      testId = $testId,
      brightness = $brightness,
      enabledValue = $enabledValue
  WHERE id = $id AND scope = $scope AND scheduleRevision = $previousRevision`,
  (scope: SchedulerScope, current: StoredSchedulerJob, job: StoredSchedulerJob) => {
    // A run can finish between reading and saving a rename, including disabling a once job.
    const rescheduled = current[scheduleRevision] !== job[scheduleRevision];
    return {
      ...encodeSchedulerJob(scope, job),
      $previousRevision: current[scheduleRevision],
      $rescheduled: rescheduled ? 1 : 0,
      $writeEnabled: rescheduled || current.enabled !== job.enabled ? 1 : 0,
    };
  },
);

const deleteSchedulerJobRow = promisifyRun(
  'DELETE FROM schedulerJob WHERE id = ? AND scope = ?',
  (id: string, scope: SchedulerScope) => [id, scope],
);

export const getStoredPlayerSchedulerJobs = async (
  playerId?: number,
): Promise<StoredPlayerSchedulerJob[]> =>
  (await getSchedulerJobsByScope('player')).filter(
    (job): job is StoredPlayerSchedulerJob =>
      'playerId' in job && (playerId == null || job.playerId === playerId),
  );

export const getStoredGmibSchedulerJobs = async (): Promise<StoredGmibSchedulerJob[]> =>
  (await getSchedulerJobsByScope('gmib')).filter(
    (job): job is StoredGmibSchedulerJob => !('playerId' in job),
  );

export const getStoredPlayerSchedulerJob = async (
  id: string,
): Promise<StoredPlayerSchedulerJob | undefined> => {
  const job = await getSchedulerJobById(id, 'player');
  return job && 'playerId' in job ? job : undefined;
};

export const getStoredGmibSchedulerJob = async (
  id: string,
): Promise<StoredGmibSchedulerJob | undefined> => {
  const job = await getSchedulerJobById(id, 'gmib');
  return job && !('playerId' in job) ? job : undefined;
};

export function createStoredSchedulerJob(
  scope: 'player',
  input: PlayerSchedulerJobInput,
): Promise<StoredPlayerSchedulerJob>;
export function createStoredSchedulerJob(
  scope: 'gmib',
  input: GmibSchedulerJobInput,
): Promise<StoredGmibSchedulerJob>;
export async function createStoredSchedulerJob(
  scope: SchedulerScope,
  input: StoredSchedulerJobInput,
): Promise<StoredSchedulerJob> {
  const job = sanitizeJob({
    ...input,
    id: input.id ?? createId(),
    [scheduleRevision]: createId(),
    enabled: input.enabled,
    lastStatus: 'idle',
  });
  await insertSchedulerJob(scope, job);
  return job;
}

function applyScheduleEdit(
  current: StoredSchedulerJob,
  input: StoredSchedulerJobInput,
): StoredSchedulerJob {
  const updated = sanitizeJob({
    ...current,
    ...input,
    id: current.id,
    [scheduleRevision]: current[scheduleRevision],
  });
  const scheduleChanged =
    updated.kind !== current.kind ||
    (updated.kind === 'once'
      ? updated.runAt !== current.runAt
      : !isDeepStrictEqual(updated.cron, sanitizeCron(current.cron)));
  if (!scheduleChanged) return updated;
  return {
    ...updated,
    [scheduleRevision]: createId(),
    lastRunAt: undefined,
    lastRunKey: undefined,
    lastStatus: 'idle',
    lastMessage: undefined,
  };
}

export function updateStoredSchedulerJob(
  scope: 'player',
  id: string,
  input: PlayerSchedulerJobInput,
): Promise<StoredPlayerSchedulerJob | undefined>;
export function updateStoredSchedulerJob(
  scope: 'gmib',
  id: string,
  input: GmibSchedulerJobInput,
): Promise<StoredGmibSchedulerJob | undefined>;
export async function updateStoredSchedulerJob(
  scope: SchedulerScope,
  id: string,
  input: StoredSchedulerJobInput,
): Promise<StoredSchedulerJob | undefined> {
  let current = await getSchedulerJobById(id, scope);
  while (current) {
    const updated = applyScheduleEdit(current, input);
    const { changes } = await updateSchedulerJobRow(scope, current, updated);
    if (changes) return getSchedulerJobById(id, scope);
    // Another editor replaced the schedule. Never write its predecessor's revision back.
    current = await getSchedulerJobById(id, scope);
  }
  return undefined;
}

export const updateStoredSchedulerJobResult = async <T extends StoredSchedulerJob>(
  scope: SchedulerScope,
  job: T,
  result: Pick<T, 'lastRunAt' | 'lastRunKey' | 'lastStatus' | 'lastMessage'> &
    Partial<Pick<T, 'enabled'>>,
): Promise<boolean> => {
  // Compare in the write itself: a reschedule can happen after the last read.
  const { changes } = await updateSchedulerJobResultRow(scope, job, result);
  return changes > 0;
};

export const deleteStoredSchedulerJob = async (
  scope: SchedulerScope,
  id: string,
): Promise<boolean> => {
  const { changes } = await deleteSchedulerJobRow(id, scope);
  return changes > 0;
};

// Use the current name for the default success message, including a rename during execution.
const updateSchedulerJobResultRow = promisifyRun(
  `UPDATE schedulerJob SET
    lastRunAt = $lastRunAt, lastRunKey = $lastRunKey,
    lastStatus = $lastStatus,
    lastMessage = CASE WHEN $lastMessage IS NULL AND $lastStatus = 'success'
      THEN 'Задание "' || name || '" выполнено' ELSE $lastMessage END,
    enabled = CASE WHEN $disable = 1 THEN 0 ELSE enabled END
  WHERE id = $id AND scope = $scope AND scheduleRevision = $scheduleRevision
    AND kind = $kind AND (kind <> 'once' OR runAt IS $runAt)`,
  (
    scope: SchedulerScope,
    job: StoredSchedulerJob,
    result: Pick<StoredSchedulerJob, 'lastRunAt' | 'lastRunKey' | 'lastStatus' | 'lastMessage'> & {
      enabled?: boolean;
    },
  ) => ({
    $scope: scope,
    $id: job.id,
    $scheduleRevision: job[scheduleRevision],
    $kind: job.kind,
    $runAt: job.runAt ?? null,
    $lastRunAt: result.lastRunAt ?? null,
    $lastRunKey: result.lastRunKey ?? null,
    $lastStatus: result.lastStatus ?? null,
    $lastMessage: result.lastMessage ?? null,
    $disable: result.enabled === false ? 1 : 0,
  }),
);

// Disable and record expiry in one write so a reschedule cannot split the two.
const claimExpiredJob = promisifyRun(
  `UPDATE schedulerJob SET enabled = 0, lastStatus = 'success', lastMessage = 'Срок действия задания истёк'
   WHERE id = $id AND scope = $scope AND enabled = 1 AND kind = 'cron'
     AND expiresAt = $expiresAt AND scheduleRevision = $scheduleRevision`,
  (scope: SchedulerScope, job: StoredSchedulerJob) => ({
    $scope: scope,
    $id: job.id,
    $scheduleRevision: job[scheduleRevision],
    $expiresAt: job.expiresAt ?? null,
  }),
);

export const claimExpiredPlayerSchedulerJob = async (
  job: StoredPlayerSchedulerJob,
): Promise<boolean> => (await claimExpiredJob('player', job)).changes > 0;

export const claimExpiredGmibSchedulerJob = async (job: StoredGmibSchedulerJob): Promise<boolean> =>
  (await claimExpiredJob('gmib', job)).changes > 0;
