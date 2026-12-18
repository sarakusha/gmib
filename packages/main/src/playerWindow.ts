import { app, dialog } from 'electron';
import path from 'path';

import debugFactory from 'debug';

import { supportsFeature } from '/@common/capabilities';
import type { Player } from '/@common/video';

import authRequest from './authRequest';
import { dbReady } from './db';
import kioskMode, { isKioskHost } from './kioskMode';
import localConfig from './localConfig';
import { getLocalPlayerConnection } from './localPlayerConnection';
import main, { activateMainWindow } from './mainWindow';
import type { CloseEvent, ManagedWindow } from './managedWindow';
import { installWindowOpenHandler } from './openHandler';
import { getLicenseState } from './licenseState';
import { getBackgroundAutoplayPlayers } from './playerStartup';
import { watchPlayerOutput } from './playerOutputHealth';
import relaunch, { needRestart } from './relaunch';
import { getPlayer, getPlayers, isPlayerActive, updateShowPlayer } from './screen';
import { createTabbedWindow } from './tabbedWindow';
import { findPlayerWindow, getAllGmibParams, registerPlayer } from './windowStore';

import type { GmibWindowParams } from '/@common/WindowParams';

const preload = path.join(__dirname, '../../preload/dist/player.cjs');
const remotePreload = path.join(__dirname, '../../preload/dist/remote.cjs');
const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:playerWindow`);
const isDevRuntime = import.meta.env.DEV && !app.isPackaged;

let isQuitting = false;

app.once('before-quit', () => {
  isQuitting = true;
});

export const getPlayerTitle = (player: Player): string =>
  `\u25b6 ${player.name ?? `player#${player.id}`}`;

type Options = {
  gmibParams?: GmibWindowParams;
  hidden?: boolean;
};

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const waitForLocalGmibParams = async (): Promise<GmibWindowParams | undefined> => {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const gmibParams = getAllGmibParams().find(({ host }) => host === 'localhost');
    if (gmibParams) return gmibParams;
    await sleep(100);
  }
  return undefined;
};

const confirmClose = (hasVisibleParent?: boolean) =>
  dialog.showMessageBox({
    message: hasVisibleParent
      ? 'Остановить и закрыть плеер?'
      : 'Остановить плеер и закрыть приложение?',
    type: 'question',
    buttons: ['Закрыть', 'Не останавливать, скрыть'],
    defaultId: 1,
    title: 'Закрыть плеер',
    detail: 'В данный момент продолжается воспроизведение',
  });

const confirmCloseRemoteOutput = (player?: Player) =>
  dialog.showMessageBox({
    message: 'Закрыть окно вывода удаленного плеера?',
    type: 'question',
    buttons: ['Закрыть вывод', 'Оставить'],
    defaultId: 1,
    cancelId: 1,
    title: 'Закрыть вывод удаленного плеера',
    detail: `Плеер ${player?.name ?? (player ? `player#${player.id}` : '')} остановлен.`,
  });

const getPlaybackState = async (
  browserWindow: ManagedWindow,
): Promise<MediaSessionPlaybackState | undefined> => {
  const state = (await browserWindow.webContents.executeJavaScript(
    'navigator.mediaSession?.playbackState',
    true,
  )) as unknown;
  return typeof state === 'string' ? (state as MediaSessionPlaybackState) : undefined;
};

const closeRemoteOutputIfStopped = async (
  browserWindow: ManagedWindow,
  playerId: number,
  gmibParams: GmibWindowParams,
): Promise<void> => {
  const { host, nibusPort } = gmibParams;
  if (!supportsFeature('remotePlayerOutputClose', gmibParams.info?.version, true)) return;

  const playbackState = await getPlaybackState(browserWindow);
  if (playbackState !== 'none') return;

  const res = await authRequest({ host, port: nibusPort + 1, api: `/player/${playerId}` });
  const remotePlayer = res?.ok ? ((await res.json()) as Player) : undefined;

  const { response } = await confirmCloseRemoteOutput(remotePlayer);
  if (response !== 0) return;

  await authRequest({
    api: `/player/${playerId}/output`,
    host,
    port: nibusPort + 1,
    method: 'DELETE',
  });
};

export const openPlayer = async (
  id: number,
  options?: Options,
): Promise<ManagedWindow | undefined> => {
  const gmibParams = options?.gmibParams ?? getLocalPlayerConnection();
  const hidden = kioskMode || options?.hidden;
  const { host, nibusPort, info } = gmibParams;
  const isRemote = host !== 'localhost';
  let player: Player | undefined;
  let browserWindow = findPlayerWindow(id, host);
  if (isRemote) {
    if (!browserWindow) {
      const res = await authRequest({ host, port: nibusPort + 1, api: `/player/${id}` });
      if (res?.ok) player = await res.json();
    }
  } else {
    // Plugins may start hidden playback before createMainWindow runs. Waiting
    // for its UI promise here would deadlock the startup chain.
    await dbReady;
    if (!hidden) await main;
    const license = getLicenseState();
    if (
      license.status === 'active' &&
      license.plan &&
      ['plus', 'premium', 'enterprise'].includes(license.plan)
    )
      player = await getPlayer(id);
  }
  if (!browserWindow) {
    if (!player) return undefined;
    const query = new URLSearchParams({
      source_id: `${id}`,
      host,
      port: `${nibusPort}`,
    });
    if (info?.version) query.set('version', info.version);
    if (isKioskHost(gmibParams)) query.set('kioskMode', '1');
    const url =
      isDevRuntime && import.meta.env.VITE_DEV_SERVER_URL
        ? `${import.meta.env.VITE_DEV_SERVER_URL}player.html?${query.toString()}`
        : `http://localhost:${nibusPort + 1}/player.html?${query.toString()}`;
    const title = getPlayerTitle(player);
    browserWindow = createTabbedWindow(
      isRemote ? `${info?.name ?? host}:${title}` : title,
      isRemote ? remotePreload : preload,
      kioskMode,
    );
    registerPlayer(browserWindow, { host, port: nibusPort, playerId: id }, gmibParams);
    isQuitting = false;
    if (!isRemote) watchPlayerOutput(browserWindow, id, url);
    browserWindow.loadURL(url).catch(err => {
      debug(`error while load player ${url}: ${err instanceof Error ? err.message : String(err)}`);
    });
    installWindowOpenHandler(browserWindow.webContents);
    void browserWindow.webContents.setVisualZoomLevelLimits(1, 1);
    // browserWindow.webContents.on('did-create-window', win => {
    //   win.once('ready-to-show', () => {
    //     console.log('READY');
    //     win.maximize();
    //     win.setFullScreen(true);
    //     win.setKiosk(true);
    //     win.setAlwaysOnTop(true);
    //   });
    // });
    // browserWindow.webContents.on('zoom-changed', (event, zoomDirection) => {
    //   setTimeout(() => browserWindow?.webContents.setZoomFactor(1.0), 100);
    //   debug(`zoom: ${browserWindow?.webContents.getZoomFactor()}`);
    // });
    // browserWindow.webContents.setLayoutZoomLevelLimits(0, 0);
    // browserWindow.show();
    let remoteCloseInProgress = false;
    browserWindow.webContents.on('render-process-gone', (event, details) => {
      debug(`<<<<CRASH>>>> player process gone: ${details.reason} (${details.exitCode})`);
      if (
        import.meta.env.PROD &&
        isRemote &&
        !isQuitting &&
        ![/* 'clean-exit', */ 'killed'].includes(details.reason)
      ) {
        debug('relaunch...');
        relaunch();
      }
    });
    browserWindow.on('close', event => {
      const closeEvent = event as CloseEvent;
      if (isRemote && !isQuitting) {
        if (remoteCloseInProgress) return;
        remoteCloseInProgress = true;
        closeEvent.preventDefault();
        const currentWindow = browserWindow;
        if (!currentWindow) return;
        void closeRemoteOutputIfStopped(currentWindow, id, gmibParams)
          .catch(err => {
            debug(
              `error while close remote player output: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          })
          .finally(() => {
            browserWindow?.close();
          });
      } else if (!needRestart() && !isQuitting) {
        closeEvent.preventDefault();
        browserWindow?.hide();
        if (!localConfig.get('autostart')) {
          void isPlayerActive(id).then(async isActive => {
            if (isActive && import.meta.env.PROD) {
              const { response } = await confirmClose();
              if (response === 1) return;
            }
            isQuitting = true;
            browserWindow?.close();
          });
        }
      }
    });
    browserWindow.on('show', () => {
      browserWindow?.webContents.send('updateVideoOuts');
      void updateShowPlayer(id);
    });
    if (!hidden)
      browserWindow.once('ready-to-show', () => {
        browserWindow?.show();
      });
    // browserWindow.setSkipTaskbar(false);
  } else {
    if (!hidden) {
      browserWindow.show();
      browserWindow.focus();
    }
    browserWindow.webContents.send('updateVideoOuts');
  }
  return browserWindow;
};

export const launchPlayers = async () => {
  await dbReady;
  const players = await getPlayers();
  // In kiosk mode only the player's saved playback state controls startup.
  const localPlayerTabs = kioskMode ? undefined : localConfig.get('localPlayerTabs');
  if (localPlayerTabs) {
    const gmibParams = await waitForLocalGmibParams();
    const restored = gmibParams
      ? await Promise.all(localPlayerTabs.map(id => openPlayer(id, { gmibParams })))
      : [];
    if (restored.every(window => window === undefined) && localConfig.get('localGmibHidden')) {
      activateMainWindow();
    }
  }
  getBackgroundAutoplayPlayers(players, localPlayerTabs).forEach(player => {
    void openPlayer(player.id, { hidden: true });
  });
};
