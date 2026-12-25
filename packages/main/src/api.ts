import { updateObservedPlayerCurrent } from './screen';
import { cancelFinitePlayback, isFinitePlaybackActive } from './finitePlaybackRegistry';
import { invalidatePlaybackOutputs } from './playbackOutputState';
import { app as electronApp } from 'electron';
import fs from 'fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'path';

import debugFactory from 'debug';
import express from 'express';
import log from 'electron-log';
import { nanoid } from 'nanoid';

import { asyncSerial, notEmpty } from '/@common/helpers';
import type { CreatePlaylist, Playlist } from '/@common/playlist';

import auth from './auth';
import { mountApiAuth } from './apiAuth';
import { mountCharonApi } from './charonApi';
import master from './MasterBrowser';
import { testsDeferred } from './config';
import { dbReady, withStatementTransaction } from './db';
import { createMediaUploadHandler } from './mediaUpload';
import getAllDisplays from './getAllDisplays';
import {
  createGmibSchedulerJob,
  deleteGmibSchedulerJob,
  getGmibSchedulerJobs,
  runGmibSchedulerJob,
  updateGmibSchedulerJob,
} from './gmibScheduler';
import { getSensors } from './history';
import kioskMode from './kioskMode';
import localConfig from './localConfig';
import { getOperatingSystem } from './operatingSystem';
import {
  getAnnouncedLicenseDocument,
  getLicenseState,
  getSessionLicenseDocument,
  hasLegacyLicenseSession,
  hasLicenseCapability,
  retryLicense,
} from './licenseState';
import { createLicenseSessionAssertion } from './licenseSessionAssertion';
import { completeLicenseActivation } from './manualLicenseActivation';
import { mountManagementSettingsApi } from './managementApi';
import { mountManagementHostsApi } from './managementHostsApi';
import { mountPlayerConfigurationApi } from './playerConfigurationApi';
import machineId from './machineId';
import updateMenu from './mainMenu';
import { deleteMedia, getAllMedia, getMediaByMD5 } from './media';
import {
  deletePage,
  getPage,
  getPageByRowID,
  getPages,
  insertPage,
  uniquePageTitle,
  updatePage,
} from './page';
import {
  deletePlayerMapping,
  getPlayerMappingById,
  getPlayerMappings,
  insertPlayerMapping,
  uniquePlayerMappingName,
  updatePlayerMapping,
} from './playerMapping';
import {
  createSchedulerJob,
  deleteSchedulerJob,
  getSchedulerJobs,
  runSchedulerJob,
  updateSchedulerJob,
} from './playerScheduler';
import { getPlayerTitle } from './playerWindow';
import {
  getPlaybackStatisticsPath,
  getPlaybackStatisticsStore,
} from './playbackStatisticsDatabase';
import { getPlaybackStatus, retryPlayback } from './playbackEvents';
import { mountPlaybackStatisticsApi } from './playbackStatisticsApi';
import { closePlayerOutputWindows, setPlayerOutputWindowsVisibility } from './openHandler';
import {
  deleteAllPlaylistItems,
  deletePlaylist,
  deletePlaylistItemById,
  getLastPlaylistItemPos,
  getPlaylist,
  getPlaylistItems,
  getPlaylists,
  insertPlaylist,
  insertPlaylistItem,
  uniquePlaylistName,
  updatePlaylist,
  writePlaylist,
} from './playlist';
import { mountAuthenticatedPluginApi, mountRemotePluginControlGateway } from './pluginApiMount';
import { pluginManagementRouter } from './pluginManagementRouter';
import relaunch from './relaunch';
import {
  clearPlayersPlaylist,
  deleteExtraAddresses,
  deletePlayer,
  deleteScreen,
  existsAddress,
  getAddresses,
  getAddressesForScreen,
  getPlayer,
  getPlayers,
  getPlaylistPlayers,
  getScreens,
  insertAddress,
  insertPlayer,
  insertScreen,
  loadScreen,
  setScreenUsbControllers,
  uniquePlayerName,
  uniqueScreenName,
  updatePlayer,
  updateScreen,
} from './screen';

import type { Screen } from '/@common/video';
import { isUsbControllerList } from '/@common/novastar';

import { getIncomingSecret } from './secret';
import { srpAuthRouter } from './srpAuthRuntime';
import { broadcast } from './server';
import { reloadScreenOutput, updateTest } from './screenOutput';
import { isLegacyBuild } from '/@common/buildChannel';
import { checkForUpdatesNoInteractive, updateAndRestart, updatesDisabledMessage } from './updater';
import { findPlayerWindow, findScreenWindow, getAllScreenParams } from './windowStore';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:api`);

// const peers = new Map<
//   number,
//   // RTCPeerConnection
//   { pc: RTCPeerConnection; candidate: Promise<RTCIceCandidateInit> }
// >();

export const mediaRoot = path.join(electronApp.getPath('userData'), 'media');

function resolveMedia(filename: string): string;
function resolveMedia(filename: string | undefined): string | undefined;
function resolveMedia(filename: undefined): undefined;
function resolveMedia(filename: string | undefined): string | undefined {
  if (typeof filename === 'string') return path.resolve(mediaRoot, filename);
  return undefined;
}

function thumbFromName(filepath: string): string;
function thumbFromName(filepath: string | undefined): string | undefined;
function thumbFromName(filepath: undefined): undefined;
function thumbFromName(filepath: string | undefined): string | undefined {
  if (typeof filepath === 'string') return `${filepath}.png`;
  return undefined;
}

fs.mkdir(mediaRoot, { recursive: true }, err => {
  if (err) {
    debug(`error while create "${mediaRoot}" directory`);
  } else {
    debug(`media store: ${mediaRoot}`);
  }
});

const api = express.Router();

api.use('/manage/v1/plugins', auth, pluginManagementRouter);
mountRemotePluginControlGateway(api);

mountApiAuth(api, {
  auth,
  getLicenseStatus: () => getLicenseState().status,
  srpRouter: srpAuthRouter,
  unsafeMode: Boolean(localConfig.get('unsafeMode')),
});

mountManagementSettingsApi(api);

mountManagementHostsApi(api);

mountCharonApi(api, master.charon, localConfig.get('charonAddresses') ?? [], addresses =>
  localConfig.set('charonAddresses', addresses),
);

mountPlayerConfigurationApi(api);

mountAuthenticatedPluginApi(api);

let runtimeApiStarted = false;

export const startRuntimeApi = async (): Promise<void> => {
  if (runtimeApiStarted) return;
  runtimeApiStarted = true;
  await Promise.all([dbReady, testsDeferred.promise]);
  const screens = await getScreens();
  // Plugin public routes are registered by startPlugins, which restores these screens later.
  await Promise.all(
    screens.filter(scr => !scr.test?.startsWith('plugin:')).map(scr => updateTest(scr)),
  );
  if (!hasLicenseCapability('novastar')) return;
  const { default: screenCheck } = await import('./novastarScreenCheckApi');
  api.use('/novastar/screen-check', auth, screenCheck);
  const [{ default: proxyMiddleware }, { default: novastarApi }] = await Promise.all([
    import('./proxyMiddleware'),
    import(import.meta.env.VITE_ANNOUNCE_PROXY),
  ]);
  api.use(proxyMiddleware);
  api.use(import.meta.env.VITE_ANNOUNCE_PATH, novastarApi);
  master.startNativeUsb();
};

api.get('/media', (req, res, next) => {
  // const { skip, take } = req.query;
  getAllMedia().then(result => res.json(result), next);
});

mountPlaybackStatisticsApi(api, getPlaybackStatisticsStore);

api.get('/playback/status', (_req, res) => {
  res.json(getPlaybackStatus());
});

api.get('/playback/settings', (_req, res) => {
  res.json({
    logRetentionDays: localConfig.get('playbackLogRetentionDays'),
    currentLogPath: getPlaybackStatisticsPath(),
  });
});

api.put('/playback/settings', (req, res) => {
  const body: unknown = req.body;
  const logRetentionDays =
    typeof body === 'object' && body !== null && 'logRetentionDays' in body
      ? body.logRetentionDays
      : undefined;
  if (
    typeof logRetentionDays !== 'number' ||
    !Number.isInteger(logRetentionDays) ||
    logRetentionDays < 1 ||
    logRetentionDays > 365
  ) {
    res.status(400).json({ message: 'logRetentionDays must be an integer from 1 to 365' });
    return;
  }
  localConfig.set('playbackLogRetentionDays', logRetentionDays);
  res.json({
    logRetentionDays,
    currentLogPath: getPlaybackStatisticsPath(),
  });
});

api.post('/playback/retry', (req, res) => {
  const body: unknown = req.body;
  const mediaId =
    typeof body === 'object' && body !== null && 'mediaId' in body ? body.mediaId : undefined;
  if (!retryPlayback(mediaId)) {
    res.status(400).json({ message: 'mediaId must be a non-empty string' });
    return;
  }
  res.sendStatus(204);
});

api.get('/media/:id', (req, res, next) => {
  getMediaByMD5(req.params.id).then(result => {
    if (result) res.json(result);
    else res.sendStatus(404);
  }, next);
});

api.post(
  '/media',
  createMediaUploadHandler(mediaRoot, req => {
    const sourceId = req.headers['x-ni-source-id'];
    broadcast({ event: 'media', remote: req.ip, ...(sourceId && { sourceId: +sourceId }) });
  }),
);

api.delete('/media/:md5', async (req, res, next) => {
  const { md5 } = req.params;
  const media = await getMediaByMD5(md5);
  const filename = media && resolveMedia(media.filename);
  deleteMedia(md5).then(del => {
    del && debug(`${md5} removed`);
    try {
      const thumbnail = thumbFromName(filename);
      if (filename && fs.existsSync(filename)) {
        fs.unlinkSync(filename);
        debug(`${media.filename} deleted`);
      }
      if (thumbnail && fs.existsSync(thumbnail)) {
        fs.unlinkSync(thumbnail);
        debug(`${path.basename(thumbnail)} deleted`);
      }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      debug(`error while deleting file ${filename}: ${message}`);
    }
    getAllMedia().then(result => res.json(result), next);
    const sourceId = req.headers['x-ni-source-id'];
    broadcast({ event: 'media', remote: req.ip, ...(sourceId && { sourceId: +sourceId }) });
  }, next);
});

// Read header and ordered rows inside one transaction. A content revision also
// detects changes made by legacy writers without migrating existing databases.
const playlistSnapshot = async (header: Omit<Playlist, 'items'>): Promise<Playlist> => {
  const snapshot = { ...header, items: await getPlaylistItems(header.id) };
  const revision = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  return { ...snapshot, revision };
};

const readPlaylist = async (id: number): Promise<Playlist | undefined> => {
  const playlist = await getPlaylist(id);
  return playlist && playlistSnapshot(playlist);
};

api.get('/playlist', async (req, res, next) => {
  try {
    const playlists = await withStatementTransaction('DEFERRED', async () => {
      const result: Playlist[] = [];
      for (const playlist of await getPlaylists()) {
        result.push(await playlistSnapshot(playlist));
      }
      return result;
    });
    res.json(playlists);
  } catch (error) {
    next(error);
  }
});

api.get('/playlist/:id', async (req, res, next) => {
  try {
    const playlist = await withStatementTransaction('DEFERRED', () => readPlaylist(+req.params.id));
    if (!playlist) return res.sendStatus(404);
    return res.json(playlist);
  } catch (error) {
    return next(error);
  }
});

// sourceId identifies a player, not a connection. Multiple editors can also share an IP.
const notifyPlaylistChanged = () => {
  try {
    broadcast({ event: 'playlist', all: true });
  } catch (error) {
    log.error('Error notifying playlist editors', error);
  }
};

api.delete('/playlist/:id', async (req, res) => {
  const id = +req.params.id;
  try {
    const { changes, players } = await writePlaylist(async () => {
      const assigned = await clearPlayersPlaylist(id);
      await deleteAllPlaylistItems(id);
      const deleted = await deletePlaylist(id);
      return { changes: deleted.changes, players: assigned.changes };
    });
    res.sendStatus(changes ? 204 : 404);
    if (changes) notifyPlaylistChanged();
    if (players) broadcast({ event: 'player', all: true });
  } catch (error) {
    log.error(`DELETE playlist ${id}`, error);
    if (!res.headersSent) res.status(500).json({ message: 'Не удалось удалить плейлист' });
  }
});

api.post('/playlist', async (req, res) => {
  try {
    const result = await writePlaylist(async () => {
      const { items = [], ...data } = await uniquePlaylistName(req.body as CreatePlaylist);
      const { lastID } = await insertPlaylist(data);
      for (const [index, item] of items.entries()) {
        await insertPlaylistItem(lastID, index, { ...item, id: nanoid() });
      }
      const playlist = await readPlaylist(lastID);
      if (!playlist) throw new Error(`Created playlist ${lastID} not found`);
      return playlist;
    });
    res.json(result);
    notifyPlaylistChanged();
  } catch (error) {
    log.error('POST playlist', error);
    res.status(500).json({ message: 'Не удалось создать плейлист' });
  }
});

const publishPlaylist = async (playlist: Playlist): Promise<void> => {
  notifyPlaylistChanged();
  try {
    const players = await getPlaylistPlayers(playlist.id);
    for (const player of players) {
      findPlayerWindow(player.id)?.webContents.send('updatePlaylist', playlist);
    }
  } catch (error) {
    log.error(`Error notifying players for playlist ${playlist.id}`, error);
  }
};

api.put('/playlist', async (req, res) => {
  try {
    const result = await writePlaylist(async () => {
      const requested = req.body as Playlist;
      // The public API also supports unconditional full replacements, including
      // adding, removing or clearing items. Old management clients omit revision.
      if (requested.revision !== undefined) {
        const current = await readPlaylist(requested.id);
        if (!current) return undefined;
        if (current.revision !== requested.revision) {
          log.warn(`PUT playlist ${requested.id}: conflicting revision`, {
            requested: requested.revision,
            current: current.revision,
          });
          return 'conflict';
        }
      }
      const { items, ...props } = await uniquePlaylistName(requested);
      const { changes } = await updatePlaylist(props);
      if (!changes) return undefined;
      await deleteAllPlaylistItems(props.id);
      for (const [index, item] of items.entries()) {
        await insertPlaylistItem(props.id, index, item);
      }
      return readPlaylist(props.id);
    });
    if (!result) {
      res.sendStatus(404);
      return;
    }
    if (result === 'conflict') {
      res.status(409).json({ message: 'Плейлист уже изменён. Повторите правку.' });
      return;
    }
    res.json(result);
    await publishPlaylist(result);
  } catch (error) {
    log.error(`PUT playlist ${(req.body as Playlist)?.id}`, error);
    res.status(500).json({ message: 'Не удалось сохранить плейлист' });
  }
});

api.patch('/playlist/:id', async (req, res) => {
  const id = +req.params.id;
  try {
    const result = await writePlaylist(async () => {
      const playlist = await getPlaylist(id);
      if (!playlist) return undefined;
      if ('insert' in req.body) {
        const { insert } = req.body as { insert: string[] };
        const offset = ((await getLastPlaylistItemPos(id)) ?? -1) + 1;
        for (const [index, md5] of insert.entries()) {
          await insertPlaylistItem(id, offset + index, { md5, id: nanoid() });
        }
      } else if ('remove' in req.body) {
        await deletePlaylistItemById(id, (req.body as { remove: string }).remove);
      }
      return playlistSnapshot(playlist);
    });
    if (!result) {
      res.sendStatus(404);
      return;
    }
    res.json(result);
    await publishPlaylist(result);
  } catch (error) {
    log.error(`PATCH playlist ${id}`, error);
    res.status(500).json({ message: 'Не удалось изменить плейлист' });
  }
});

api.get('/screen', (req, res, next) => {
  getScreens()
    .then(screens =>
      Promise.all(
        screens.map(async props => ({
          ...props,
          addresses: await getAddressesForScreen(props.id),
        })),
      ),
    )
    .then(results => res.json(results))
    .catch(next);
});

api.get('/screen/:id', (req, res, next) => {
  loadScreen(+req.params.id)
    .then(props => {
      if (!props) res.sendStatus(404);
      else res.json(props);
    })
    .catch(next);
});

api.post('/screen', async (req, res, next) => {
  try {
    const { lastID } = await insertScreen(await uniqueScreenName(req.body));
    const scr = await loadScreen(lastID);
    if (scr) void updateTest(scr);
    res.json(scr);
    broadcast({ event: 'screen', remote: req.ip });
  } catch (e) {
    next(e);
  }
});

api.delete('/screen/:id', (req, res, next) => {
  const id = +req.params.id;
  const win = findScreenWindow(id);
  if (win) {
    win.close();
  }
  deleteScreen(id)
    .then(({ changes }) => {
      res.sendStatus(changes ? 204 : 404);
      broadcast({ event: 'screen', remote: req.ip });
    })
    .catch(next);
});

api.put('/screen', async (req, res, next) => {
  try {
    const { addresses, ...props } = req.body as Screen;
    const { changes } = await updateScreen(await uniqueScreenName(props));
    if (changes === 0) {
      res.sendStatus(404);
      return;
    }
    if (addresses && addresses.length > 0) {
      await Promise.all(
        addresses.map(async address => {
          if (!(await existsAddress(props.id, address))) {
            await insertAddress(props.id, address);
          }
        }),
      );
    }
    await deleteExtraAddresses(props.id, addresses);
    const result = await loadScreen(props.id);
    if (result) void updateTest(result, true);
    res.json(result);
    broadcast({ event: 'screen', remote: req.ip });
  } catch (e) {
    debug(`error while update screen: ${e}`);
    next(e);
  }
});

api.put('/screen/:id/usb', async (req, res, next) => {
  const id = Number(req.params.id);
  const paths = (req.body as { paths?: unknown } | undefined)?.paths;
  if (!hasLicenseCapability('novastar')) {
    res.sendStatus(403);
    return;
  }
  if (!Number.isSafeInteger(id) || id < 1 || (paths !== null && !isUsbControllerList(paths))) {
    res.sendStatus(400);
    return;
  }
  try {
    const { changes } = await setScreenUsbControllers(id, paths);
    if (!changes) {
      res.sendStatus(404);
      return;
    }
    res.json({ paths });
    broadcast({ event: 'screen', all: true });
  } catch (error) {
    next(error);
  }
});

api.put('/screen/:id/reload', async (req, res, next) => {
  try {
    if (await reloadScreenOutput(+req.params.id)) res.end();
    else res.sendStatus(404);
  } catch (error) {
    next(error);
  }
});

api.get('/address', (req, res, next) => {
  getAddresses()
    .then(addresses => res.json([...new Set(addresses)]))
    .catch(next);
});

api.get('/player', (req, res, next) => {
  getPlayers()
    .then(players => res.json(players))
    .catch(next);
});

api.get('/player/:id', (req, res, next) => {
  const id = +req.params.id;
  getPlayer(id)
    .then(player => {
      if (!player) res.sendStatus(404);
      else res.json(player);
    })
    .catch(next);
});

api.delete('/player/:id', (req, res, next) => {
  const id = +req.params.id;
  deletePlayer(id)
    .then(({ changes }) => {
      res.sendStatus(changes ? 204 : 404);
      broadcast({ event: 'player', remote: req.ip });
      updateMenu();
    })
    .catch(next);
});

api.post('/player', async (req, res, next) => {
  try {
    const { lastID } = await insertPlayer(await uniquePlayerName(req.body));
    const player = await getPlayer(lastID);
    res.json(player);
    broadcast({ event: 'player', remote: req.ip });
    updateMenu();
  } catch (e) {
    next(e);
  }
});

// Playback observations never become commands or change persisted autoplay.
api.put('/player-observation', async (req, res, next) => {
  try {
    const { id, current } = req.body;
    if (
      !Number.isSafeInteger(id) ||
      id < 1 ||
      (current !== undefined && typeof current !== 'string')
    ) {
      res.sendStatus(400);
      return;
    }
    if (!isFinitePlaybackActive(id)) await updateObservedPlayerCurrent(id, current);
    res.sendStatus(204);
  } catch (error) {
    next(error);
  }
});

api.put('/player', async (req, res, next) => {
  try {
    const { id } = req.body;
    cancelFinitePlayback(id);
    const { changes } = await updatePlayer(await uniquePlayerName(req.body));
    if (!changes) res.sendStatus(404);
    else {
      if (!id || typeof id !== 'number') {
        res.sendStatus(400);
        return;
      }
      const player = await getPlayer(id);
      if (!player) res.sendStatus(404);
      else {
        res.json(player);
        broadcast({ event: 'player', remote: req.ip });
        const win = findPlayerWindow(player.id);
        if (win) {
          win.setTitle(getPlayerTitle(player));
          win.webContents.send('player', player);
        }
        updateMenu();
      }
    }
  } catch (e) {
    next(e);
  }
});

api.get('/scheduler', async (req, res, next) => {
  try {
    const playerId = typeof req.query.playerId === 'string' ? +req.query.playerId : undefined;
    res.json(await getSchedulerJobs(Number.isFinite(playerId) ? playerId : undefined));
  } catch (e) {
    next(e);
  }
});

api.post('/scheduler', async (req, res, next) => {
  try {
    const job = await createSchedulerJob(req.body);
    res.json(job);
    broadcast({ event: 'schedulerJobs', data: [job.playerId], all: true });
  } catch (e) {
    next(e);
  }
});

api.put('/scheduler/:id', async (req, res, next) => {
  try {
    const job = await updateSchedulerJob(req.params.id, req.body);
    if (!job) {
      res.sendStatus(404);
      return;
    }
    res.json(job);
    broadcast({ event: 'schedulerJobs', data: [job.playerId], all: true });
  } catch (e) {
    next(e);
  }
});

api.post('/scheduler/:id/run', async (req, res, next) => {
  try {
    const job = await runSchedulerJob(req.params.id);
    if (!job) {
      res.sendStatus(404);
      return;
    }
    res.json(job);
  } catch (e) {
    next(e);
  }
});

api.delete('/scheduler/:id', async (req, res, next) => {
  try {
    const deleted = await deleteSchedulerJob(req.params.id);
    res.sendStatus(deleted ? 204 : 404);
    broadcast({ event: 'schedulerJobs', data: [0], all: true });
  } catch (e) {
    next(e);
  }
});

api.get('/gmib-scheduler', async (_req, res, next) => {
  try {
    res.json(await getGmibSchedulerJobs());
  } catch (e) {
    next(e);
  }
});

api.post('/gmib-scheduler', async (req, res, next) => {
  try {
    const job = await createGmibSchedulerJob(req.body);
    res.json(job);
    broadcast({ event: 'gmibSchedulerJobs', all: true });
  } catch (e) {
    next(e);
  }
});

api.put('/gmib-scheduler/:id', async (req, res, next) => {
  try {
    const job = await updateGmibSchedulerJob(req.params.id, req.body);
    if (!job) {
      res.sendStatus(404);
      return;
    }
    res.json(job);
    broadcast({ event: 'gmibSchedulerJobs', all: true });
  } catch (e) {
    next(e);
  }
});

api.post('/gmib-scheduler/:id/run', async (req, res, next) => {
  try {
    const job = await runGmibSchedulerJob(req.params.id);
    if (!job) {
      res.sendStatus(404);
      return;
    }
    res.json(job);
    broadcast({ event: 'gmibSchedulerJobs', all: true });
  } catch (e) {
    next(e);
  }
});

api.delete('/gmib-scheduler/:id', async (req, res, next) => {
  try {
    const deleted = await deleteGmibSchedulerJob(req.params.id);
    res.sendStatus(deleted ? 204 : 404);
    broadcast({ event: 'gmibSchedulerJobs', all: true });
  } catch (e) {
    next(e);
  }
});

api.get('/display', (req, res) => {
  res.json(getAllDisplays());
});

api.get('/mapping', async (req, res) => res.json(await getPlayerMappings()));

api.post('/mapping', async (req, res, next) => {
  try {
    const data = await uniquePlayerMappingName(req.body);
    const { lastID } = await insertPlayerMapping(data);
    const mapping = await getPlayerMappingById(lastID);
    const win = mapping && findPlayerWindow(mapping.player);
    if (mapping) invalidatePlaybackOutputs(mapping.player);
    if (win) win.webContents.send('updateVideoOuts');
    res.json(mapping);
    broadcast({ event: 'mapping', remote: req.ip });
  } catch (e) {
    next(e);
  }
});

api.put('/mapping', async (req, res, next) => {
  try {
    const { id, ...props } = await uniquePlayerMappingName(req.body);
    const previous = await getPlayerMappingById(id);
    const { changes } = await updatePlayerMapping(id, props);
    if (!changes) {
      res.sendStatus(404);
      return;
    }
    const mapping = await getPlayerMappingById(id);
    if (previous && previous.player !== mapping?.player) {
      invalidatePlaybackOutputs(previous.player);
      findPlayerWindow(previous.player)?.webContents.send('updateVideoOuts');
    }
    const win = mapping && findPlayerWindow(mapping.player);
    if (mapping) invalidatePlaybackOutputs(mapping.player);
    if (win) win.webContents.send('updateVideoOuts');
    res.json(mapping);
    broadcast({ event: 'mapping', remote: req.ip });
  } catch (e) {
    next(e);
  }
});

api.delete('/mapping/:id', async (req, res) => {
  const id = +req.params.id;
  const mapping = await getPlayerMappingById(id);
  if (!mapping) {
    res.sendStatus(404);
  } else {
    await deletePlayerMapping(id);
    broadcast({ event: 'mapping', remote: req.ip });
    const win = mapping && findPlayerWindow(mapping.player);
    if (mapping) invalidatePlaybackOutputs(mapping.player);
    if (win) win.webContents.send('updateVideoOuts');
    res.sendStatus(204);
  }
});

api.put('/player/:id/stop', (req, res) => {
  const win = findPlayerWindow(+req.params.id);
  if (win) win.webContents.send('stop', +req.params.id);
  res.end();
});

api.put('/player/:id/output', (req, res) => {
  const { visible } = req.body as { visible?: unknown };
  if (typeof visible !== 'boolean') return res.sendStatus(400);
  setPlayerOutputWindowsVisibility(visible, +req.params.id);
  return res.sendStatus(204);
});

api.delete('/player/:id/output', (req, res) => {
  const closed = closePlayerOutputWindows(+req.params.id);
  res.sendStatus(closed ? 204 : 404);
});

api.get('/identifier', (req, res) => {
  res.send(localConfig.get('identifier'));
});

api.get('/announce', async (req, res) => {
  const announce = localConfig.get('announce');
  const iv = localConfig.get('iv');
  const sessionDocument = getSessionLicenseDocument();
  const challenge = req.headers['x-ni-license-session-challenge'];
  const identifier = req.headers['x-ni-identifier'];
  const sessionSecret =
    typeof identifier === 'string' ? await getIncomingSecret(identifier) : undefined;
  const licenseSession =
    sessionDocument && typeof challenge === 'string' && sessionSecret
      ? createLicenseSessionAssertion(sessionDocument, challenge, sessionSecret)
      : undefined;
  res.json({
    announce,
    iv,
    license: getAnnouncedLicenseDocument(),
    // Keep the existing legacy announce contract until migration succeeds and restarts.
    ...(!hasLegacyLicenseSession() && { licenseProtocol: 2 }),
    licenseState: getLicenseState(),
    ...(licenseSession && { licenseSession }),
    key: await machineId,
    ...(kioskMode && { kioskMode: true }),
    autostart: localConfig.get('autostart'),
    exactWindowPlacement: localConfig.get('exactWindowPlacement'),
    info: {
      name: os.hostname().replace(/\.local\.?$/, ''),
      version: import.meta.env.VITE_APP_VERSION,
      platform: os.platform(),
      arch: os.arch(),
    },
  });
});

api.post('/activate', async (req, res) => {
  const { key, name } = req.body;
  const data = {
    key,
    name,
    deviceId: await machineId,
    version: import.meta.env.VITE_APP_VERSION,
    os: getOperatingSystem(),
  };
  // debug(`activate: ${JSON.stringify(data)}`);
  try {
    await completeLicenseActivation(data, AbortSignal.timeout(10_000));
    res.end();
    relaunch();
  } catch (error) {
    const { message } = error as Error;
    res.status(500).send(message);
    debug(`ERROR: ${message}`);
  }
});

api.post('/license/retry', async (_req, res) => {
  const result = await retryLicense();
  if (result.state.status !== 'active') {
    res.status(409).send(result.state.message || 'Действующая лицензия не найдена');
    return;
  }
  res.end();
  if (result.relaunchRequired) setTimeout(relaunch, 100);
});

api.post('/checkForUpdates', (req, res) => {
  if (isLegacyBuild) {
    res.status(409).send(updatesDisabledMessage);
    return;
  }
  checkForUpdatesNoInteractive().then(
    info => {
      debug(`CHECK: ${JSON.stringify(info)}`);
      res.json(info ?? '');
    },
    err => {
      res.status(500).send((err as Error).message);
    },
  );
});

api.post('/update', (req, res) => {
  if (isLegacyBuild) {
    res.status(409).send(updatesDisabledMessage);
    return;
  }
  updateAndRestart().then(
    () => res.end(),
    err => {
      res.status(500).send((err as Error).message);
    },
  );
});

api.post('/autostart', (req, res) => {
  if (kioskMode) {
    res.status(409).send('Запуском GMIB в режиме киоска управляет системная служба');
    return;
  }
  const { value } = req.body;
  localConfig.set('autostart', !!value);
  res.end();
});

api.post('/exactWindowPlacement', (req, res) => {
  const { value } = req.body;
  localConfig.set('exactWindowPlacement', !!value);
  res.end();
  setTimeout(relaunch, 100);
});

api.post('/relaunch', (req, res) => {
  res.end();
  relaunch();
});

// api.get('/health', (req, res) => {
//   res.json(localConfig)
// })

api.get('/pages', (req, res, next) => {
  void testsDeferred.promise.finally(() => {
    getPages().then(pages => res.json(pages), next);
  });
});

api.post('/pages', async (req, res, next) => {
  try {
    const { lastID } = await insertPage(await uniquePageTitle(req.body));
    const page = await getPageByRowID(lastID);
    res.json(page);
    broadcast({ event: 'page', remote: req.ip });
  } catch (e) {
    next(e);
  }
});

api.put('/pages/:id', async (req, res, next) => {
  try {
    const { changes } = await updatePage(await uniquePageTitle({ ...req.body, id: req.params.id }));
    if (!changes) res.sendStatus(404);
    else {
      res.json(await getPage(req.params.id));
      const params = getAllScreenParams();
      const screens = await asyncSerial(
        params.filter(({ test }) => test === req.params.id).map(({ screenId }) => screenId),
        loadScreen,
      );
      // console.log('SCREENS', screens.length);
      await Promise.all(screens.filter(notEmpty).map(scr => updateTest(scr, true)));
      broadcast({ event: 'page', remote: req.ip });
    }
  } catch (e) {
    next(e);
  }
});

api.delete('/pages/:id', async (req, res, next) => {
  try {
    const { changes } = await deletePage(req.params.id);
    res.sendStatus(changes ? 204 : 404);
    broadcast({ event: 'page', remote: req.ip });
  } catch (err) {
    next(err);
  }
});

api.get('/sensors', (req, res, next) => {
  const { after } = req.query;
  const arg = typeof after === 'string' && parseInt(after, 10);
  getSensors(arg || Date.now() - 1000 * 60 * 60 * 24).then(data => res.json(data), next);
});

export default api;
