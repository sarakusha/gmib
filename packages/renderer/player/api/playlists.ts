import { createEntityAdapter, type EntityState } from '@reduxjs/toolkit';
import { createApi, type FetchArgs, type FetchBaseQueryError } from '@reduxjs/toolkit/query/react';
import debugFactory from 'debug';
import { enqueueSnackbar } from 'notistack';
import type { SetStateAction } from 'react';

import type { CreatePlaylist, InsertMedia, Playlist, RemoveMedia } from '/@common/playlist';

import baseQuery from '../../common/authBaseQuery';
import createDebouncedAsyncThunk from '../../common/createDebouncedAsyncThunk';
import type { AppDispatch, AppThunk, AppThunkConfig, RootState } from '../store';
import { setCurrentPlaylist } from '../store/currentSlice';
import { selectCurrentPlaylist } from '../store/selectors';
import { sourceId } from '../utils';

import playerApi, { playerAdapter, selectPlayer, selectPlayers } from './player';

const adapter = createEntityAdapter<Playlist>({
  sortComparer: (a, b) =>
    a.creationTime && b.creationTime
      ? new Date(b.creationTime).getTime() - new Date(a.creationTime).getTime()
      : 0,
});

export const { selectAll: selectPlaylists, selectById: selectPlaylistById } =
  adapter.getSelectors();

const selectPlayerData = playerApi.endpoints.getPlayers.select();

// Kept outside Playlist so that editor state never becomes part of a PUT.
type Edit = 'rename' | 'content' | 'drag' | { requestId: string };
type PlaylistCache = EntityState<Playlist, number> & { editing: Partial<Record<number, Edit>> };

// PUT replaces the entire playlist. A pending rename must not restore items that
// another editor removed while the operator was typing.
function keepLocalEdit(cache: PlaylistCache, incoming: Playlist): Playlist {
  const edit = cache.editing[incoming.id];
  const local = cache.entities[incoming.id];
  if (!edit || !local) return incoming;
  return edit === 'rename' ? { ...incoming, name: local.name } : local;
}

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:playlist`);

function reportWriteError(message: string, error: unknown) {
  debug('%s %O', message, error);
  enqueueSnackbar(message, { variant: 'error', preventDuplicate: true });
}

// A playlist may have an unsent draft and several asynchronous writes. Serialize
// each editor's operations per playlist, including hosts without revision tokens.
const writes = new Map<number, Promise<unknown>>();
function queuePlaylistWrite<T>(id: number, write: () => Promise<T>): Promise<T> {
  const previous = writes.get(id);
  const current = previous ? previous.then(write, write) : write();
  writes.set(id, current);
  const release = () => {
    if (writes.get(id) === current) writes.delete(id);
  };
  void current.then(release, release);
  return current;
}

// A PATCH can finish while a newer local reorder or rename is still being
// edited. Preserve its order, but use the server's membership and revision.
function afterItemChange(cache: PlaylistCache, saved: Playlist): Playlist {
  const local = cache.entities[saved.id];
  const edit = cache.editing[saved.id];
  if (!local || !edit || edit === 'rename') return keepLocalEdit(cache, saved);
  const byId = new Map(saved.items.map(item => [item.id, item]));
  const items: Playlist['items'] = [];
  for (const { id } of local.items) {
    const item = byId.get(id);
    if (item) items.push(item);
    byId.delete(id);
  }
  if (local.items.length) items.push(...byId.values());
  return { ...saved, name: local.name, flags: local.flags, items };
}

const playlistApi = createApi({
  refetchOnReconnect: true,
  invalidationBehavior: 'delayed',
  baseQuery,
  reducerPath: 'playlistApi',
  tagTypes: ['playlist'],
  endpoints: build => ({
    getPlaylists: build.query<PlaylistCache, void>({
      query: () => 'playlist',
      transformResponse: (response: Playlist[]) =>
        adapter.addMany(adapter.getInitialState({ editing: {} }), response),
      merge(draft, incoming) {
        // A refresh can start before the debounce expires or while dragging.
        // Accept changes to other lists without losing the unsaved draft.
        const editing = Object.keys(draft.editing);
        if (!editing.length) return incoming;
        const entities = { ...incoming.entities };
        for (const id of editing.map(Number)) {
          if (entities[id]) entities[id] = keepLocalEdit(draft, entities[id]);
          else delete draft.editing[id];
        }
        draft.ids = incoming.ids;
        draft.entities = entities;
      },
      providesTags: result =>
        result
          ? [
              { type: 'playlist' as const, id: 'LIST' },
              ...result.ids.map(id => ({ type: 'playlist' as const, id })),
            ]
          : [{ type: 'playlist' as const, id: 'LIST' }],
      async onQueryStarted(_, { queryFulfilled, getState, getCacheEntry, dispatch }) {
        // An interrupted read leaves the current selection intact until reconnect.
        const result = await queryFulfilled.catch(() => undefined);
        if (!result) return;
        const { data } = getCacheEntry();
        if (!data) return;
        const state = getState() as RootState;
        const current = selectCurrentPlaylist(state);
        if (current != null && data.entities[current]) return;
        const players = selectPlayerData(state).data;
        const assigned = players && selectPlayer(players, sourceId)?.playlistId;
        const next = assigned != null && data.entities[assigned] ? assigned : (data.ids[0] ?? null);
        if (next !== current) dispatch(setCurrentPlaylist(next));
      },
    }),
    createPlaylist: build.mutation<Playlist, CreatePlaylist>({
      query: create => ({
        url: 'playlist',
        method: 'POST',
        body: create,
      }),
      async onQueryStarted(create, { dispatch, queryFulfilled }) {
        replaceOlderRead(dispatch);
        const result = await queryFulfilled.catch(({ error }) => {
          reportWriteError('Не удалось создать плейлист', error);
        });
        if (!result) return;
        const { data } = result;
        dispatch(
          playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
            adapter.addOne(draft, data);
          }),
        );
      },
    }),
    updatePlaylist: build.mutation<Playlist, Playlist>({
      query: playlist => ({
        url: 'playlist',
        method: 'PUT',
        body: playlist,
      }),
      async onQueryStarted({ id, name }, { dispatch, getState, queryFulfilled, requestId }) {
        replaceOlderRead(dispatch);
        dispatch(
          playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
            draft.editing[id] = { requestId };
          }),
        );
        let conflict = false;
        const result = await queryFulfilled.catch(reason => {
          const { error } = reason;
          conflict = !reason.isUnhandledError && reason.error.status === 409;
          reportWriteError(
            conflict ? 'Плейлист уже изменён. Повторите правку.' : 'Не удалось сохранить плейлист',
            error,
          );
        });
        const saved = result?.data;
        dispatch(
          playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
            const edit = draft.editing[id];
            const local = draft.entities[id];
            if (!local || !edit) return;
            if (!conflict && (typeof edit !== 'object' || edit.requestId !== requestId)) {
              // This draft follows our own write. Only carry forward its new token
              // and a server-assigned name if the user did not rename it again.
              if (saved?.id === id) {
                if (saved.revision !== undefined) local.revision = saved.revision;
                if (local.name === name) local.name = saved.name;
              }
              return;
            }
            delete draft.editing[id];
            if (saved?.id === id) adapter.setOne(draft, saved);
          }),
        );
        const cache = selectPlaylistData(getState() as RootState).data;
        if (saved?.id !== id && cache?.entities[id] && !cache.editing[id])
          dispatch(playlistApi.util.invalidateTags([{ type: 'playlist', id: 'LIST' }]));
      },
    }),
    insertMedia: build.mutation<Playlist, InsertMedia>({
      queryFn: ({ id, insert }, api, _extra, query) => changeItems(id, { insert }, api, query),
    }),
    removeMedia: build.mutation<Playlist, RemoveMedia>({
      queryFn: ({ id, itemId }, api, _extra, query) =>
        changeItems(id, { remove: itemId }, api, query),
    }),
    deletePlaylist: build.mutation<void, number>({
      queryFn: (id, _api, _extra, query) =>
        queuePlaylistWrite(id, async () => {
          const response = await query({ url: `playlist/${id}`, method: 'DELETE' });
          return response.error ? { error: response.error } : { data: undefined };
        }),
      invalidatesTags: (_result, _error, id) => [
        { type: 'playlist' as const, id: 'LIST' },
        { type: 'playlist' as const, id },
      ],
      onQueryStarted(id, { dispatch, queryFulfilled }) {
        replaceOlderRead(dispatch);
        const playerResult = dispatch(
          playerApi.util.updateQueryData('getPlayers', undefined, draft => {
            selectPlayers(draft).forEach(player => {
              if (player.playlistId === id) {
                playerAdapter.updateOne(draft, {
                  id: player.id,
                  changes: { playlistId: null, current: undefined },
                });
              }
            });
          }),
        );
        const patchResult = dispatch(
          playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
            adapter.removeOne(draft, id);
          }),
        );
        queryFulfilled.catch(({ error }) => {
          reportWriteError('Не удалось удалить плейлист', error);
          patchResult.undo();
          playerResult.undo();
        });
      },
    }),
  }),
});

// An already running GET can finish after this mutation and undo its result.
// Invalidate while the mutation is pending so the replacement waits for it.
function replaceOlderRead(dispatch: AppDispatch) {
  const read = dispatch(playlistApi.util.getRunningQueryThunk('getPlaylists', undefined));
  if (!read) return;
  read.abort();
  dispatch(playlistApi.util.invalidateTags([{ type: 'playlist', id: 'LIST' }]));
}

// Save any earlier draft before a PATCH, including an explicit clear followed
// immediately by an insertion. The old debounce will find no remaining draft.
function flushDraft(id: number, dispatch: AppDispatch, getState: () => unknown) {
  const data = selectPlaylistData(getState() as RootState).data;
  const edit = data?.editing[id];
  const playlist = data?.entities[id];
  if (!playlist || (edit !== 'rename' && edit !== 'content')) return undefined;
  return dispatch(playlistApi.endpoints.updatePlaylist.initiate(playlist));
}

function changeItems(
  id: number,
  body: { insert: string[] } | { remove: string },
  api: Parameters<typeof baseQuery>[1],
  query: (arg: FetchArgs) => ReturnType<typeof baseQuery>,
): Promise<{ data: Playlist } | { error: FetchBaseQueryError }> {
  const dispatch = api.dispatch as AppDispatch;
  replaceOlderRead(dispatch);
  return queuePlaylistWrite(id, async () => {
    const save = flushDraft(id, dispatch, api.getState);
    if (save) await save;
    const before = selectPlaylistData(api.getState() as RootState).data?.entities[id];
    if ('remove' in body) {
      dispatch(
        playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
          const playlist = draft.entities[id];
          if (playlist) playlist.items = playlist.items.filter(item => item.id !== body.remove);
        }),
      );
    }
    const result = await query({ url: `playlist/${id}`, method: 'PATCH', body });
    if (result.error) {
      reportWriteError('Не удалось изменить плейлист', result.error);
      // A refetch can also fail offline. Restore just the missing row, not
      // the entire previous snapshot, so newer edits survive the failed PATCH.
      if ('remove' in body && before) {
        const index = before.items.findIndex(item => item.id === body.remove);
        dispatch(
          playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
            const local = draft.entities[id];
            if (!local || index < 0 || local.items.some(item => item.id === body.remove)) return;
            if (draft.editing[id] === 'content' && !local.items.length) return;
            local.items.splice(index, 0, before.items[index]);
          }),
        );
      }
      dispatch(playlistApi.util.invalidateTags([{ type: 'playlist', id: 'LIST' }]));
      return { error: result.error };
    }
    const saved = result.data as Playlist;
    dispatch(
      playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
        if (draft.entities[id]) adapter.setOne(draft, afterItemChange(draft, saved));
      }),
    );
    return { data: saved };
  });
}

export const {
  useGetPlaylistsQuery,
  useCreatePlaylistMutation,
  useDeletePlaylistMutation,
  // useUpdatePlaylistMutation,
  useInsertMediaMutation,
  useRemoveMediaMutation,
} = playlistApi;

export const useGetPlaylists = () =>
  playlistApi.useGetPlaylistsQuery(undefined, {
    selectFromResult: ({ data, ...other }) => ({
      data: data && selectPlaylists(data),
      ...other,
    }),
    // pollingInterval: 5000,
  });

export const useGetPlaylistById = (id?: number | null) =>
  playlistApi.useGetPlaylistsQuery(undefined, {
    skip: !id,
    selectFromResult: ({ data, ...other }) => ({
      data: id && data ? selectPlaylistById(data, id) : undefined,
      ...other,
    }),
  });

const selectPlaylistData = playlistApi.endpoints.getPlaylists.select();

const debouncedUpdatePlaylist = createDebouncedAsyncThunk<void, Playlist, AppThunkConfig>(
  'playlistApi/pendingUpdate',
  async ({ id }, { dispatch, getState }) => {
    await queuePlaylistWrite(id, async () => {
      await flushDraft(id, dispatch, getState);
    });
  },
  200,
  { maxWait: 1000, selectId: ({ id }) => id },
);

export const updatePlaylist =
  (id: number | null, update: SetStateAction<Playlist>): AppThunk =>
  (dispatch, getState) => {
    if (id == null) return;
    const data = selectPlaylistData(getState()).data;
    const prev = data && selectPlaylistById(data, id);
    if (!prev) return;
    const playlist = typeof update === 'function' ? update(prev) : update;
    dispatch(
      playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
        const edit = draft.editing[id];
        const rename =
          (!edit || edit === 'rename') &&
          prev.name !== playlist.name &&
          prev.items === playlist.items &&
          prev.flags === playlist.flags;
        draft.editing[id] = rename ? 'rename' : 'content';
        adapter.setOne(draft, playlist);
      }),
    );
    void dispatch(debouncedUpdatePlaylist(playlist));
  };

export const moveItem =
  (id: number, from: number, to: number): AppThunk =>
  dispatch => {
    if (id == null) return;
    dispatch(
      playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
        const prev = selectPlaylistById(draft, id);
        if (!prev) return;
        const { items, ...other } = prev;
        const newItems = [...items];
        const [item] = newItems.splice(from, 1);
        if (!item) return;
        newItems.splice(to, 0, item);
        draft.editing[id] = 'drag';
        adapter.setOne(draft, { items: newItems, ...other });
      }),
    );
  };

export default playlistApi;
