import type { Display } from 'electron';
import { BrowserWindow, screen } from 'electron';

import debugFactory from 'debug';

import type { Screen } from '/@common/video';
import { DefaultDisplays } from '/@common/video';
import { findById } from '/@common/helpers';

import { port } from './config';
import machineId from './machineId';
import { getLicenseState } from './licenseState';
import kioskMode from './kioskMode';
import { placeKioskScreen } from './kioskScreenView';
import { createTestWindow } from './mainWindow';
import { formatNetworkError } from './networkError';
import { arrangeOutputWindows, configureOutputWindowInteractivity } from './openHandler';
import { getPage } from './page';
import { getScreen } from './screen';
import { isScreenOutputHidden } from './outputVisibility';
import {
  createSearchParams,
  findScreenParams,
  findScreenWindow,
  isEqualOptions,
  registerScreen,
} from './windowStore';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:screenOutput`);

const hideCursorCSS = `html, body {
  cursor: url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=), none;
  user-select: none;
}`;

const transparentOutputCSS = `html, body {
  background: transparent !important;
  background-color: transparent !important;
}`;

type OutputFailure = { status: 'error'; message: string; detail?: string };
export type ScreenOutputResult = { status: 'shown' | 'hidden' | 'off' } | OutputFailure;

const errorDetail = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const failure = (message: string, detail?: string): OutputFailure => ({
  status: 'error',
  message,
  detail,
});

const connectionError =
  /^offline$|\bERR_(CONNECTION_|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE|NAME_NOT_RESOLVED|TIMED_OUT)/i;
const loadFailure = (detail: string): OutputFailure =>
  failure(
    connectionError.test(detail) ? 'Нет соединения с сервером' : 'Ошибка загрузки теста',
    detail,
  );

const pendingUpdates = new Map<number, Promise<unknown>>();
const loadErrors = new WeakMap<BrowserWindow, OutputFailure>();

export const getScreenOutputError = (screenId: number): string | undefined => {
  const params = findScreenParams(screenId);
  const window = params && BrowserWindow.fromId(params.id);
  const error = window && !window.isDestroyed() ? loadErrors.get(window) : undefined;
  return error?.detail ?? error?.message;
};

const queueUpdate = <T>(id: number, work: () => Promise<T>): Promise<T> => {
  const previous = pendingUpdates.get(id) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(work);
  pendingUpdates.set(id, current);
  const cleanup = () => {
    if (pendingUpdates.get(id) === current) pendingUpdates.delete(id);
  };
  void current.then(cleanup, cleanup);
  return current;
};

const updateTestImpl = async (scr: Screen, force = false): Promise<ScreenOutputResult> => {
  const { id } = scr;
  const prev = findScreenParams(id);
  const win = prev && BrowserWindow.fromId(prev.id);
  if (!scr.width || scr.width < 0 || !scr.height || scr.height < 0) {
    if (win && !win.isDestroyed()) win.close();
    return scr.test ? failure('Неверный размер экрана') : { status: 'off' };
  }
  if (!scr.test) {
    if (win && !win.isDestroyed()) win.hide();
    return { status: 'off' };
  }
  const primary = screen.getPrimaryDisplay();
  const displays = screen.getAllDisplays();
  let display: Display | undefined;
  switch (scr.display) {
    case DefaultDisplays.Primary:
      display = primary;
      break;
    case DefaultDisplays.Secondary:
      display = displays.find(item => item.id !== primary.id);
      break;
    default:
      if (typeof scr.display === 'number') {
        display = findById(displays, scr.display);
      }
      break;
  }
  const page = await getPage(scr.test);
  if (win?.isDestroyed()) return failure('Окно вывода закрыто');
  if (!display || !page?.url?.trim()) {
    win?.hide();
    if (!display) return failure('Монитор не найден');
    return failure(page ? 'Не задан адрес теста' : 'Тест не найден');
  }
  if ((kioskMode || !page.permanent) && getLicenseState().status !== 'active') {
    win?.hide();
    return failure('Требуется активация GMIB');
  }

  const needReload = force || !win || !prev || !isEqualOptions(scr, prev) || loadErrors.has(win);
  const params = createSearchParams(scr);
  params.append('port', port.toString());
  const url = (page.permanent ? `${page.url}?${params}` : page.url).replaceAll(
    '${resources}',
    process.resourcesPath,
  );
  const windowBounds = kioskMode
    ? display.bounds
    : {
        x: scr.left + display.bounds.x,
        y: scr.top + display.bounds.y,
        width: scr.width,
        height: scr.height,
      };
  const isNewWindow = !win;
  const testWindow =
    win ??
    createTestWindow(windowBounds.width, windowBounds.height, windowBounds.x, windowBounds.y);
  configureOutputWindowInteractivity(testWindow);
  registerScreen(testWindow, scr);
  const contents = kioskMode
    ? placeKioskScreen(testWindow, {
        x: scr.left,
        y: scr.top,
        width: scr.width,
        height: scr.height,
      })
    : testWindow.webContents;
  const unavailable = () => testWindow.isDestroyed() || contents.isDestroyed();
  // Capture this attempt's failure before the next queued update can clear the window error.
  const currentFailure = () =>
    unavailable() ? failure('Окно вывода закрыто') : loadErrors.get(testWindow);
  const recordError = (error: OutputFailure) => {
    if (unavailable()) return failure('Окно вывода закрыто');
    loadErrors.set(testWindow, error);
    testWindow.hide();
    debug(`Screen ${id}: ${formatNetworkError(error.detail ?? error.message)}`);
    return error;
  };
  if (isNewWindow) {
    let retryTimer: NodeJS.Timeout | undefined;
    contents.on('did-navigate', (event, navigationUrl, status, statusText) => {
      // HTTP error documents still resolve loadURL(), unlike transport failures.
      if (status >= 400) {
        recordError(
          failure(
            `Ошибка загрузки теста (HTTP ${status})`,
            `HTTP ${status}${statusText ? ` ${statusText}` : ''}`,
          ),
        );
      }
    });
    contents.on(
      'did-fail-load',
      (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === -3 || unavailable()) return;
        recordError(loadFailure(errorDescription || `Ошибка загрузки (${errorCode})`));
        if (retryTimer) clearTimeout(retryTimer);
        const failedTest = findScreenParams(id)?.test;
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          void queueUpdate(id, async () => {
            if (unavailable() || !loadErrors.has(testWindow)) return;
            const current = await getScreen(id);
            if (!unavailable() && current && current.test === failedTest) {
              await updateTestImpl(current, true);
            }
          }).catch(error => debug(`Retry error: ${String(error)}`));
        }, 5000);
        retryTimer.unref();
      },
    );
    testWindow.once('closed', () => {
      if (retryTimer) clearTimeout(retryTimer);
    });
  }
  testWindow.setAlwaysOnTop(true, 'screen-saver');
  if (kioskMode) {
    testWindow.setBounds(windowBounds, false);
    testWindow.setKiosk(true);
  } else {
    testWindow.setKiosk(false);
    testWindow.setPosition(windowBounds.x, windowBounds.y);
    testWindow.setSize(windowBounds.width, windowBounds.height);
  }
  if (page.userAgent && !contents.userAgent.includes(page.userAgent)) {
    void machineId.then(mid => {
      if (unavailable()) return;
      contents.userAgent = `${contents.userAgent} ${page.userAgent} machineid/${mid}`;
    });
  }
  if (needReload) {
    testWindow.hide();
    loadErrors.delete(testWindow);
    try {
      if (kioskMode) await contents.loadURL(url);
      else await testWindow.loadURL(url);
    } catch (error) {
      const failed = currentFailure();
      if (failed) return failed;
      const detail = errorDetail(error);
      if (detail.includes('ERR_ABORTED')) return failure('Загрузка теста прервана', detail);
      return recordError(loadFailure(detail));
    }
    const navigationFailure = currentFailure();
    if (navigationFailure) return navigationFailure;
    try {
      await contents.insertCSS(
        scr.outputTransparent ? `${hideCursorCSS}\n${transparentOutputCSS}` : hideCursorCSS,
      );
    } catch (error) {
      return (
        currentFailure() ?? recordError(failure('Ошибка оформления теста', errorDetail(error)))
      );
    }
  }
  const failed = currentFailure();
  if (failed) return failed;
  if (isScreenOutputHidden(scr.id)) {
    testWindow.hide();
    return { status: 'hidden' };
  }
  testWindow.showInactive();
  arrangeOutputWindows();
  if (unavailable()) return failure('Окно вывода закрыто');
  return testWindow.isVisible() ? { status: 'shown' } : failure('Не удалось показать окно вывода');
};

export const updateTest = (scr: Screen, force = false): Promise<ScreenOutputResult> =>
  queueUpdate(scr.id, () => updateTestImpl(scr, force));

export const reloadScreenOutput = async (id: number): Promise<boolean> => {
  const window = findScreenWindow(id);
  if (!window || window.isDestroyed()) return false;
  if (!kioskMode) {
    window.reload();
    return true;
  }
  // The kiosk host is empty. Reload the page and its CSS using the latest
  // geometry, after any in-flight change to this screen has finished.
  let found = false;
  await queueUpdate(id, async () => {
    const current = await getScreen(id);
    if (!current || window.isDestroyed()) return;
    found = true;
    await updateTestImpl(current, true);
  });
  return found;
};
