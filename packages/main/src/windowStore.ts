import { app, BrowserWindow, ipcMain } from 'electron';
import os from 'node:os';

import debugFactory from 'debug';
import pick from 'lodash/pick';

import type { Screen } from '/@common/video';

import { externalRequest } from './externalRequest';
import getAnnounce from './getAnnounce';

import type {
  GmibWindowParams,
  PlayerWindowParams,
  ScreenOptions,
  ScreenWindowParams,
  WindowParams,
} from '/@common/WindowParams';
import { gmibVariables, impScreenProps, isGmib, isPlayer, isScreen } from '/@common/WindowParams';

import { initializePritunlClient } from './linux';
import { decodeLegacyLicense } from './legacyLicense';
import { applyLicensePresentation } from './licensePresentation';
import { getLicenseState, getSessionLicensePresentation } from './licenseState';
import localConfig from './localConfig';
import { getOperatingSystem } from './operatingSystem';
import machineIdPromise from './machineId';
import { getTabbedWindowById } from './tabbedWindow';

import type { ManagedWindow } from './managedWindow';
import { applyLegacyLicenseUpdate, parseLegacyLicenseUpdate } from './legacyLicenseStorage';
import { checkForUpdatesNoInteractive, updateAndRestart } from './updater';
import { isLegacyBuild } from '/@common/buildChannel';

export const licenseNames = ['basic', 'standard', 'plus', 'premium', 'enterprise'] as const;

export type LicenseName = (typeof licenseNames)[number];

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:windowStore`);

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

let zIndex = Number.MIN_SAFE_INTEGER;

export const getZIndex = (): number => zIndex++;

// const defaultConfig = parse('{}') as LocalConfig;

const store = new Map<number, WindowParams>();
const listeners = new Set<() => void>();

const emitChange = (): void => {
  listeners.forEach(listener => listener());
};

let knockInterval: NodeJS.Timeout;
let attempts = 0;
const MAX_KNOCK_ATTEMPTS = 10;

const register = (browserWindow: ManagedWindow): number => {
  const { id } = browserWindow;
  if (!store.has(id)) {
    browserWindow.once('closed', () => {
      store.delete(id);
      emitChange();
    });
  }
  return id;
};

export const onWindowStoreChange = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const knockKnock = async (params: GmibWindowParams): Promise<void> => {
  const { key, machineId, host } = params;
  if (host !== 'localhost') return;
  const data = {
    key,
    name: os.hostname().replace(/\.local$/, ''),
    deviceId: machineId,
    version: import.meta.env.VITE_APP_VERSION,
    os: getOperatingSystem(),
    knock: localConfig.get('knock'),
  };

  try {
    await externalRequest(
      `${import.meta.env.VITE_LICENSE_SERVER}/api/knock`,
      {
        method: 'PUT',
        signal: AbortSignal.timeout(10_000),
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(data),
      },
      async result => {
        if (result.ok) {
          const update = parseLegacyLicenseUpdate(await result.json());
          if (isLegacyBuild) delete update.autoUpdate;
          if (update.autoUpdate && !localConfig.get('autoUpdate')) {
            checkForUpdatesNoInteractive()
              .then(info => {
                if (info) {
                  debug(`update-available: ${info.version}`);
                  void updateAndRestart();
                }
              })
              .catch(err => {
                debug(`error while autoUpdate: ${err}`);
              });
          }
          if (update.pritunl) {
            initializePritunlClient(update.pritunl).catch(err => {
              debug(`error while initialize pritunl: ${err}`);
            });
            delete update.pritunl;
          }
          applyLegacyLicenseUpdate(localConfig, update);
          // setTimeout(() => knockKnock(params), 6 * HOUR).unref();
          attempts = 0;
        } else {
          attempts += 1;
          if (attempts < MAX_KNOCK_ATTEMPTS)
            setTimeout(() => {
              void knockKnock(params);
            }, 10 * MINUTE).unref();
          debug(`error while knocking: ${await result.text()}`);
        }
      },
    );
  } catch (error) {
    debug(`error while knocking: ${(error as Error).message}`);
    attempts += 1;
    if (attempts < MAX_KNOCK_ATTEMPTS)
      setTimeout(() => {
        void knockKnock(params);
      }, 10 * MINUTE).unref();
  }
};

export const registerGmib = async (
  browserWindow: ManagedWindow,
  { host, nibusPort: port }: Pick<GmibWindowParams, 'host' | 'nibusPort'>,
): Promise<GmibWindowParams | undefined> => {
  const id = register(browserWindow);
  // console.log('REGISTER', browserWindow.id);
  // debug(`register gmib: ${id}`);
  const params: GmibWindowParams = {
    id,
    type: 'gmib',
    host,
    nibusPort: port,
    zIndex: getZIndex(),
    update: values => {
      const result = Object.assign(params, pick(values, gmibVariables));
      const { update: _, ...props } = result;
      browserWindow.webContents.send('gmib-params', props);
      emitChange();
      return result;
    },
  };
  const isLocal = host === 'localhost';
  const announce = isLocal
    ? await (async () => {
        const machineId = await machineIdPromise;
        const licenseState = getLicenseState();
        const legacy = decodeLegacyLicense(
          { announce: localConfig.get('announce'), iv: localConfig.get('iv') },
          machineId,
        );
        return {
          machineId,
          licenseState,
          autostart: localConfig.get('autostart'),
          exactWindowPlacement: localConfig.get('exactWindowPlacement'),
          info: {
            name: os.hostname().replace(/\.local\.?$/, ''),
            version: import.meta.env.VITE_APP_VERSION,
            platform: os.platform(),
            arch: os.arch(),
          },
          ...(typeof legacy?.key === 'string' ? { key: legacy.key } : {}),
          ...getSessionLicensePresentation(),
        };
      })()
    : await getAnnounce(host, port + 1);
  if (typeof announce === 'object' && !browserWindow.isDestroyed()) {
    const { message: announcedMessage, ...data } = announce;
    const message = announcedMessage;
    Object.assign(params, data);
    if (isLocal && params.licenseState?.status === 'active' && params.key) {
      void knockKnock(params);
      clearInterval(knockInterval);
      knockInterval = setInterval(() => {
        void knockKnock(params);
      }, 6 * HOUR).unref();
    }
    const announceWindow = () => {
      const { update: _, ...props } = params;
      browserWindow.webContents.send('gmib-params', props);
      if (typeof message === 'string' && message) {
        import.meta.env.VITE_ANNOUNCE_HOST &&
          import(import.meta.env.VITE_ANNOUNCE_HOST).then(
            ({ default: getHost }) => {
              const hostWindow = getHost(browserWindow);
              const dateAnnounce = getHost(data)(import.meta.env.VITE_ANNOUNCE_DATE);
              applyLicensePresentation(
                message,
                isLocal || Reflect.get(data, 'licenseProtocol') === 2,
                dateAnnounce,
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                hostWindow(import.meta.env.VITE_ANNOUNCE_WINDOW).bind(
                  hostWindow(import.meta.env.VITE_ANNOUNCE_BIND),
                ),
              );
            },
            err => {
              debug(`error while import: ${err}`);
            },
          );
      }
    };
    browserWindow.webContents.on('did-finish-load', announceWindow);
    if (!browserWindow.webContents.isLoading()) announceWindow();
  }
  if (browserWindow.isDestroyed()) return undefined;
  store.set(id, params);
  emitChange();
  return params;
};

export const registerScreen = (browserWindow: BrowserWindow, scr: Screen) => {
  const id = register(browserWindow);
  const {
    test,
    borderTop,
    borderBottom,
    borderLeft,
    borderRight,
    width,
    height,
    moduleWidth,
    moduleHeight,
    outputTransparent,
    zIndex,
  }: ScreenOptions = scr;
  const params: ScreenWindowParams = {
    id,
    zIndex: zIndex ?? 0,
    type: 'screen',
    screenId: scr.id,
    test,
    borderTop,
    borderBottom,
    borderLeft,
    borderRight,
    width,
    height,
    moduleWidth,
    moduleHeight,
    outputTransparent,
  };
  store.set(id, params);
  emitChange();
};

export const registerPlayer = (
  browserWindow: ManagedWindow,
  { playerId, host, port }: Pick<PlayerWindowParams, 'playerId' | 'host' | 'port'>,
  parent: GmibWindowParams,
): number => {
  const id = register(browserWindow);
  store.set(id, { id, type: 'player', playerId, host, port, parent, zIndex: getZIndex() });
  emitChange();
  return id;
};

export const getAllGmibParams = () => [...store.values()].filter(isGmib);

export const getAllScreenParams = () => [...store.values()].filter(isScreen);

export const isEqualOptions = (a: ScreenOptions, b: ScreenOptions): boolean =>
  impScreenProps.reduce((res, key) => res && a[key] === b[key], true);

export const createSearchParams = <T extends ScreenOptions>(options: T): URLSearchParams =>
  new URLSearchParams(
    impScreenProps.reduce<[string, string][]>((res, key) => {
      const value = options[key];
      return value != null ? [...res, [key, value.toString()]] : res;
    }, []),
  );

export const findScreenParams = (screenId: number): ScreenWindowParams | undefined =>
  getAllScreenParams().find(item => item.screenId === screenId);
export const findScreenWindow = (screenId: number): BrowserWindow | undefined => {
  const params = findScreenParams(screenId);
  return params && (BrowserWindow.fromId(params.id) ?? undefined);
};

export const getPlayerParams = () => [...store.values()].filter(isPlayer);

export const findPlayerParams = (
  playerId: number,
  host = 'localhost',
): PlayerWindowParams | undefined =>
  getPlayerParams().find(item => item.playerId === playerId && item.host === host);
export const findPlayerWindow = (
  playerId: number,
  host = 'localhost',
): ManagedWindow | undefined => {
  const params = findPlayerParams(playerId, host);
  return params && findManagedWindow(params.id);
};

export const findManagedWindow = (id: number): ManagedWindow | undefined =>
  getTabbedWindowById(id) ?? BrowserWindow.fromId(id) ?? undefined;

export const findParamsByWebContentsId = (id: number): WindowParams | undefined =>
  [...store.values()].find(params => {
    const win = findManagedWindow(params.id);
    return win?.webContents.id === id;
  });

export default store as ReadonlyMap<number, WindowParams>;

void app.whenReady().then(() => {
  ipcMain.handle('getParams', (event, name: keyof WindowParams) => {
    // A tab belongs to a shared native window; only its own renderer identifies
    // the connection. The native owner's id must not select another context.
    const params = findParamsByWebContentsId(event.sender.id);
    if (params) {
      return params?.[name];
    }
    return undefined;
  });
});
