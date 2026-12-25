import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { defaultCron, type GmibSchedulerJobInput } from '/@common/scheduler';
import { DefaultDisplays } from '/@common/video';

const mock = vi.hoisted(() => ({
  root: '',
  hidden: false,
  createWindow: vi.fn(),
  fromId: vi.fn(),
  broadcast: vi.fn(),
  warn: vi.fn(),
  params: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { getPath: () => mock.root, on: vi.fn(), quit: vi.fn() },
  screen: {
    getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0 } }),
    getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0 } }],
  },
  BrowserWindow: { fromId: mock.fromId },
}));
vi.mock('electron-log', () => ({
  default: { debug: vi.fn(), error: vi.fn(), log: vi.fn(), info: vi.fn(), warn: mock.warn },
}));
vi.mock('../src/config', () => ({ port: 9001 }));
vi.mock('../src/licenseState', () => ({ getLicenseState: () => ({ status: 'active' }) }));
vi.mock('../src/kioskMode', () => ({ default: false }));
vi.mock('../src/machineId', () => ({ default: Promise.resolve('machine') }));
vi.mock('../src/mainWindow', () => ({ createTestWindow: mock.createWindow }));
vi.mock('../src/openHandler', () => ({
  arrangeOutputWindows: vi.fn(),
  configureOutputWindowInteractivity: vi.fn(),
}));
vi.mock('../src/outputVisibility', () => ({ isScreenOutputHidden: () => mock.hidden }));
vi.mock('../src/server', () => ({ broadcast: mock.broadcast }));
vi.mock('../src/windowStore', () => ({
  createSearchParams: () => new URLSearchParams(),
  findScreenParams: mock.params,
  registerScreen: (win: { id: number }, scr: { test?: string }) =>
    mock.params.mockReturnValue({ id: win.id, test: scr.test }),
}));

const input: GmibSchedulerJobInput = {
  action: 'show-test',
  name: 'Проверка',
  kind: 'once',
  runAt: '2026-01-01T10:00:00Z',
  priority: 0,
  enabled: true,
  screenId: 1,
  testId: 'page',
};
let scheduler: typeof import('../src/gmibScheduler');
let screens: typeof import('../src/screen');
let store: typeof import('../src/schedulerStore');
const loadURL = vi.fn();
const showInactive = vi.fn();
let contents: EventEmitter;

beforeAll(async () => {
  mock.root = await fs.mkdtemp(path.join(os.tmpdir(), 'gmib-scheduled-output-'));
  const { dbReady, promisifyRun } = await import('../src/db');
  await dbReady;
  await promisifyRun("INSERT INTO screen (id, name) VALUES (1, 'Screen')")();
  await promisifyRun(
    "INSERT INTO page (id, title, url) VALUES ('page', 'Test', 'https://example.invalid/')",
  )();
  scheduler = await import('../src/gmibScheduler');
  screens = await import('../src/screen');
  store = await import('../src/schedulerStore');
});
afterAll(async () => {
  const { closeDatabase } = await import('../src/db');
  await closeDatabase();
  await fs.rm(mock.root, { recursive: true, force: true });
});
beforeEach(async () => {
  vi.clearAllMocks();
  mock.hidden = false;
  mock.params.mockReturnValue(undefined);
  contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, insertCSS: vi.fn() });
  let visible = false;
  const win = Object.assign(new EventEmitter(), {
    id: 7,
    webContents: contents,
    isDestroyed: () => false,
    isVisible: () => visible,
    setAlwaysOnTop: vi.fn(),
    setKiosk: vi.fn(),
    setPosition: vi.fn(),
    setSize: vi.fn(),
    hide: () => {
      visible = false;
    },
    showInactive: showInactive.mockImplementation(() => {
      visible = true;
    }),
    loadURL,
  });
  mock.fromId.mockReturnValue(win);
  mock.createWindow.mockReturnValue(win);
  await screens.updateScreen({
    id: 1,
    name: 'Screen',
    width: 320,
    height: 240,
    left: 0,
    top: 0,
    display: DefaultDisplays.Primary,
  });
});
afterEach(() => vi.useRealTimers());

it('records each forced reload of the same test, including recovery on a later run', async () => {
  const job = await scheduler.createGmibSchedulerJob(input);
  const run = () => scheduler.runGmibSchedulerJob(job.id);
  const success = { lastStatus: 'success', lastMessage: 'Задание "Проверка" выполнено' };
  expect(await run()).toMatchObject(success);
  loadURL.mockRejectedValueOnce(new Error('offline'));
  expect(await run()).toMatchObject({
    lastStatus: 'error',
    lastMessage: 'Нет соединения с сервером',
  });
  expect(await run()).toMatchObject(success);
  expect(mock.createWindow).toHaveBeenCalledOnce();
  expect(loadURL).toHaveBeenCalledTimes(3);
  expect(showInactive).toHaveBeenCalledTimes(2);
});

it.each([false, true])(
  'reports HTTP 503 in SQLite and the notification (manual=%s)',
  async manual => {
    loadURL.mockImplementationOnce(async () => {
      contents.emit('did-navigate', {}, '', 503, 'Service Unavailable');
    });
    const job = await scheduler.createGmibSchedulerJob(input);
    const result = manual
      ? await scheduler.runGmibSchedulerJob(job.id)
      : await scheduler.executeGmibSchedulerJob(job, { disableOnce: true });
    const message = 'Ошибка загрузки теста (HTTP 503)';
    const expected = { enabled: manual, lastStatus: 'error', lastMessage: message };
    expect(result).toMatchObject(expected);
    expect(await store.getStoredGmibSchedulerJob(job.id)).toMatchObject(expected);
    expect(await screens.getScreen(1)).toMatchObject({ test: 'page' });
    expect(showInactive).not.toHaveBeenCalled();
    expect(mock.broadcast.mock.calls.map(([event]) => event)).toEqual([
      { event: 'screen', all: true },
      {
        event: 'gmibScheduler',
        all: true,
        data: [{ id: job.id, name: input.name, status: 'error', message }],
      },
    ]);
    expect(mock.warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 503 Service Unavailable'));
  },
);

it('keeps the failed cron occurrence after a successful network retry', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  loadURL.mockImplementationOnce(async () => {
    contents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', '', true);
    throw new Error('ERR_CONNECTION_REFUSED');
  });
  const job = await scheduler.createGmibSchedulerJob({
    ...input,
    kind: 'cron',
    cron: defaultCron(),
    runAt: undefined,
  });
  const result = await scheduler.executeGmibSchedulerJob(job, { disableOnce: true });
  const expected = { enabled: true, lastStatus: 'error', lastMessage: 'Нет соединения с сервером' };
  expect(result).toMatchObject(expected);
  expect(showInactive).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(() => expect(showInactive).toHaveBeenCalledOnce());
  expect(loadURL).toHaveBeenCalledTimes(2);
  expect(await store.getStoredGmibSchedulerJob(job.id)).toMatchObject(expected);
  expect(mock.broadcast).toHaveBeenCalledTimes(2);
});

it('preserves intentional hiding and explains it in the success message', async () => {
  mock.hidden = true;
  const job = await scheduler.createGmibSchedulerJob(input);
  expect(await scheduler.runGmibSchedulerJob(job.id)).toMatchObject({
    lastStatus: 'success',
    lastMessage: 'Тест загружен, вывод скрыт',
  });
  expect(loadURL).toHaveBeenCalledOnce();
  expect(showInactive).not.toHaveBeenCalled();
});

it('rejects showing on an absent monitor but still allows turning the test off', async () => {
  await screens.updateScreen({
    ...(await screens.getScreen(1))!,
    display: DefaultDisplays.Secondary,
  });
  const show = await scheduler.createGmibSchedulerJob(input);
  expect(await scheduler.runGmibSchedulerJob(show.id)).toMatchObject({
    lastStatus: 'error',
    lastMessage: 'Монитор не найден',
  });
  expect((await screens.getScreen(1))?.test).toBe('page');
  const hide = await scheduler.createGmibSchedulerJob({
    ...input,
    action: 'hide-test',
    testId: undefined,
  });
  expect(await scheduler.runGmibSchedulerJob(hide.id)).toMatchObject({ lastStatus: 'success' });
  expect((await screens.getScreen(1))?.test).toBeUndefined();
  expect(mock.createWindow).not.toHaveBeenCalled();
});

it('refreshes the saved screen on unexpected window errors without exposing raw diagnostics', async () => {
  mock.createWindow.mockImplementationOnce(() => {
    throw new Error('Window failed at https://example.invalid/path?secret=token');
  });
  const job = await scheduler.createGmibSchedulerJob(input);
  expect(await scheduler.runGmibSchedulerJob(job.id)).toMatchObject({
    lastStatus: 'error',
    lastMessage: 'Не удалось показать тест',
  });
  expect(mock.broadcast).toHaveBeenCalledWith({ event: 'screen', all: true });
  expect(mock.warn).toHaveBeenCalledWith(expect.stringContaining('Window failed'));
  expect(JSON.stringify(mock.warn.mock.calls)).not.toContain('secret=token');
});
