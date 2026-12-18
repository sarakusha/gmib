import { setupListeners } from '@reduxjs/toolkit/query';
import debugFactory from 'debug';
import type { SetStateAction } from 'react';

import { supportsFeature } from '/@common/capabilities';
import { getUrl, host, isRemoteSession, port, version } from '/@common/remote';
import type { Player } from '/@common/video';

import { connectEvents } from '../../common/eventConnection';
import type { AppDispatch, AppThunk, RootState } from '../store';
import {
  setCurrentPlaylistItem,
  setDuration,
  setPlaybackState,
  setPosition,
  setRemoteConnected,
} from '../store/currentSlice';
import { sourceId } from '../utils';

import mappingApi from './mapping';
import mediaApi from './media';
import playerApi, { debouncedUpdatePlayer, playerAdapter, selectPlayer } from './player';
import playbackApi from './playback';
import playlistApi, { selectPlaylistById } from './playlists';
import schedulerApi from './scheduler';
import { playbackStatusFromSocketMessage, setPlaybackStatus } from '../playback/playbackStore';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:updatePlayer`);

type SocketMessage = {
  event: string;
  data: unknown[];
};

export const applyPlaybackStatusMessage = (
  dispatch: AppDispatch,
  event: string,
  data: unknown[],
): boolean => {
  const status = playbackStatusFromSocketMessage(event, data);
  if (!status) return false;
  setPlaybackStatus(status);
  void dispatch(playbackApi.util.upsertQueryData('getPlaybackStatus', undefined, status));
  return true;
};

const selectPlayersData = playerApi.endpoints.getPlayers.select();
const selectPlaylistData = playlistApi.endpoints.getPlaylists.select();

const getFirstItemFactory =
  (getState: () => RootState) =>
  (playlistId?: number | null): string | undefined => {
    const playlistsData = selectPlaylistData(getState()).data;
    return playlistId && playlistsData
      ? selectPlaylistById(playlistsData, playlistId)?.items[0]?.id
      : undefined;
  };

const getNextItemFactory =
  (getState: () => RootState) =>
  (playlistId?: number | null, current?: string): string | undefined => {
    const playlistsData = selectPlaylistData(getState()).data;
    if (!playlistId || !playlistsData) return undefined;
    const playlist = selectPlaylistById(playlistsData, playlistId);
    if (!playlist || playlist.items.length === 0) return undefined;
    if (!current) return playlist.items[0].id;
    const index = playlist.items.findIndex(item => item.id === current);
    const next = (index + 1) % playlist.items.length;
    return playlist.items[next].id;
  };

const isValidItemFactory =
  (getState: () => RootState) =>
  (playlistId?: number | null, current?: string): boolean | undefined => {
    const playlistsData = selectPlaylistData(getState()).data;
    if (!playlistId || !playlistsData) return undefined;
    const playlist = selectPlaylistById(playlistsData, playlistId);
    if (!playlist || playlist.items.length === 0) return undefined;
    if (!current) return false;
    const index = playlist.items.findIndex(item => item.id === current);
    return index !== -1;
  };
const updatePlayer =
  (id: number, update: SetStateAction<Player>, observation = false): AppThunk =>
  (dispatch, getState) => {
    dispatch(
      playerApi.util.updateQueryData('getPlayers', undefined, draft => {
        const prev = selectPlayer(draft, id);
        if (!prev) throw new Error(`Unknown player: ${id}`);
        let player: Player = typeof update === 'function' ? update(prev) : update;
        if (isValidItemFactory(getState)(player.playlistId, player.current) === false) {
          player = { ...player, current: getFirstItemFactory(getState)(player.playlistId) };
        }
        if (observation && supportsFeature('playerPlaylistRepeat', version, isRemoteSession))
          void dispatch(
            playerApi.endpoints.observePlayer.initiate({ id, current: player.current }),
          );
        else void dispatch(debouncedUpdatePlayer(player));
        playerAdapter.setOne(draft, player);
      }),
    );
  };

export const playerPlay = () => updatePlayer(sourceId, props => ({ ...props, autoPlay: true }));
export const playerPause = () => updatePlayer(sourceId, props => ({ ...props, autoPlay: false }));
export const playerNext = (): AppThunk => (dispatch, getState) => {
  const playersData = selectPlayersData(getState()).data;
  const player = playersData && selectPlayer(playersData, sourceId);
  const next = getNextItemFactory(getState)(player?.playlistId, player?.current);
  if (next && next === player?.current) {
    window.mediaStream.seek?.(0);
    dispatch(setPosition(0));
  }
  dispatch(
    updatePlayer(sourceId, props => ({
      ...props,
      current: getNextItemFactory(getState)(props.playlistId, props.current),
      autoPlay: true,
    })),
  );
  dispatch(setPlaybackState('playing'));
};
export const playerStop = (): AppThunk => dispatch => {
  dispatch(
    updatePlayer(sourceId, props => ({
      ...props,
      current: undefined,
      autoPlay: false,
    })),
  );
  dispatch(setPosition(0));
  // dispatch(setDuration(0));
};
export const clearPlayer = (): AppThunk => dispatch => {
  dispatch(
    updatePlayer(sourceId, props => ({
      ...props,
      autoPlay: false,
      current: undefined,
      playlistId: null,
    })),
  );
  dispatch(setPlaybackState('none'));
  dispatch(setPosition(0));
  dispatch(setDuration(0));
};

export const connectPlayerEvents = (dispatch: AppDispatch): (() => void) => {
  const url = `ws://${host}:${+port + 1}`;
  const onMessage = (e: MessageEvent<string>) => {
    try {
      const msg: unknown = JSON.parse(e.data);
      if (
        typeof msg === 'object' &&
        msg !== null &&
        'event' in msg &&
        typeof (msg as SocketMessage).event === 'string' &&
        'data' in msg &&
        Array.isArray((msg as SocketMessage).data) &&
        (sourceId === (msg as SocketMessage).data[0] || (msg as SocketMessage).data[0] === 0)
      ) {
        const { event, data } = msg as SocketMessage;
        switch (event) {
          case 'setDuration':
            dispatch(setDuration(data[1] as number));
            break;
          case 'finiteCurrentPlaylistItem':
          case 'setCurrentPlaylistItem':
            {
              const [, itemId, mediaId] = data;
              dispatch({
                ...setCurrentPlaylistItem(
                  typeof itemId === 'string'
                    ? {
                        itemId,
                        ...(typeof mediaId === 'string' ? { mediaId } : {}),
                      }
                    : undefined,
                ),
                meta: {
                  runtimeOnly: event === 'finiteCurrentPlaylistItem',
                  runtimeObservation: true,
                },
              });
            }
            break;
          case 'setPosition':
            {
              const [, position, duration] = data;
              if (typeof duration === 'number') dispatch(setDuration(duration));
              if (typeof position === 'number') dispatch(setPosition(position));
            }
            break;
          case 'finitePlaybackState':
          case 'setPlaybackState':
            dispatch({
              ...setPlaybackState(data[1] as Parameters<typeof setPlaybackState>[0]),
              meta: { runtimeOnly: event === 'finitePlaybackState', runtimeObservation: true },
            });
            break;
          case 'media':
            void dispatch(
              mediaApi.endpoints.getMedia.initiate(undefined, {
                subscribe: false,
                forceRefetch: true,
              }),
            );
            break;
          case 'player':
            void dispatch(
              playerApi.endpoints.getPlayers.initiate(undefined, {
                subscribe: false,
                forceRefetch: true,
              }),
            );
            break;
          case 'playlist':
            void dispatch(
              playlistApi.endpoints.getPlaylists.initiate(undefined, {
                subscribe: false,
                forceRefetch: true,
              }),
            );
            break;
          case 'schedulerJobs':
            dispatch(schedulerApi.util.invalidateTags([{ type: 'scheduler', id: 'LIST' }]));
            break;
          case 'scheduler':
            window.dispatchEvent(
              new CustomEvent('player-scheduler', {
                detail: data[1],
              }),
            );
            dispatch(schedulerApi.util.invalidateTags([{ type: 'scheduler', id: 'LIST' }]));
            break;
          case 'mapping':
            void dispatch(
              mappingApi.endpoints.getMappings.initiate(undefined, {
                subscribe: false,
                forceRefetch: true,
              }),
            );
            break;
          case 'playback:status':
            applyPlaybackStatusMessage(dispatch, event, data);
            break;
          default:
            break;
        }
      }
    } catch {
      debug(`unknown event: ${e.data}`);
    }
  };
  if (!isRemoteSession) {
    const socket = new WebSocket(url);
    socket.onopen = () => socket.send(JSON.stringify({ sourceId }));
    socket.onmessage = onMessage;
    return () => socket.close();
  }

  // The host can disappear while the local network stays online. Drive query
  // subscriptions from the event channel, independently of the WebRTC preview.
  return setupListeners(dispatch, (_, { onOnline, onOffline }) =>
    connectEvents(url, {
      sourceId,
      onMessage,
      probe: async signal =>
        (await fetch(getUrl('/api/identifier'), { signal, cache: 'no-store' })).ok,
      restore: () =>
        dispatch(
          playerApi.endpoints.getPlayers.initiate(undefined, {
            subscribe: false,
            forceRefetch: true,
          }),
        ).unwrap(),
      onDisconnect() {
        dispatch(setRemoteConnected(false));
        dispatch(onOffline());
        // Pending reads would deduplicate the next refresh against the broken
        // connection. Leave mutations and file transfers alone.
        const reads = [
          ...dispatch(playerApi.util.getRunningQueriesThunk()),
          ...dispatch(mediaApi.util.getRunningQueriesThunk()),
          ...dispatch(playlistApi.util.getRunningQueriesThunk()),
          ...dispatch(mappingApi.util.getRunningQueriesThunk()),
          ...dispatch(schedulerApi.util.getRunningQueriesThunk()),
          ...dispatch(playbackApi.util.getRunningQueriesThunk()),
        ];
        reads.forEach(request => request.abort());
      },
      onOpen(recovered) {
        dispatch(setRemoteConnected(true));
        if (recovered) dispatch(onOnline());
      },
    }),
  );
};

export default updatePlayer;
