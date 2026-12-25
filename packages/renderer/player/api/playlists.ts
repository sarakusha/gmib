import { createEntityAdapter, type EntityState } from '@reduxjs/toolkit';
import { createApi } from '@reduxjs/toolkit/query/react';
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
        const { data } = await queryFulfilled;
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
      async onQueryStarted({ id }, { dispatch, getState, queryFulfilled, requestId }) {
        replaceOlderRead(dispatch);
        dispatch(
          playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
            draft.editing[id] = { requestId };
          }),
        );
        const result = await queryFulfilled.catch(() => undefined);
        // A newer draft, drag or request owns the entry even if its debounce has expired.
        const cache = selectPlaylistData(getState() as RootState).data;
        const edit = cache?.editing[id];
        if (typeof edit !== 'object' || edit.requestId !== requestId) return;
        const saved = result?.data;
        dispatch(
          playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
            delete draft.editing[id];
            if (saved?.id === id && draft.entities[id]) adapter.setOne(draft, saved);
          }),
        );
        if (saved?.id !== id && cache?.entities[id])
          dispatch(playlistApi.util.invalidateTags([{ type: 'playlist', id: 'LIST' }]));
      },
    }),
    insertMedia: build.mutation<Playlist, InsertMedia>({
      query: ({ id, insert }) => ({
        url: `playlist/${id}`,
        method: 'PATCH',
        body: { insert },
      }),
      onQueryStarted({ id }, { dispatch, queryFulfilled }): Promise<void> {
        return applyItemChange(dispatch, id, queryFulfilled);
      },
    }),
    removeMedia: build.mutation<Playlist, RemoveMedia>({
      query: ({ id, itemId }) => ({
        url: `playlist/${id}`,
        method: 'PATCH',
        body: { remove: itemId },
      }),
      onQueryStarted({ id, itemId }, { dispatch, queryFulfilled }): Promise<void> {
        const patchResult = dispatch(
          playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
            const playlist = selectPlaylistById(draft, id);
            if (playlist) {
              const items = playlist.items.filter(item => item.id !== itemId);
              adapter.updateOne(draft, { id, changes: { items } });
            }
          }),
        );
        return applyItemChange(dispatch, id, queryFulfilled, patchResult.undo);
      },
    }),
    deletePlaylist: build.mutation<void, number>({
      query: id => ({
        url: `playlist/${id}`,
        method: 'DELETE',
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
        queryFulfilled.catch(() => {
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

// PATCH also returns the complete playlist. An earlier PUT must not restore its old items.
async function applyItemChange(
  dispatch: AppDispatch,
  id: number,
  queryFulfilled: Promise<{ data: Playlist }>,
  undo?: () => void,
): Promise<void> {
  replaceOlderRead(dispatch);
  const { patches } = dispatch(
    playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
      if (typeof draft.editing[id] === 'object') delete draft.editing[id];
    }),
  );
  const result = await queryFulfilled.catch(() => undefined);
  if (!result) {
    undo?.();
    // The superseded PUT may have succeeded. Check its result after both writes settle.
    if (patches.length)
      dispatch(playlistApi.util.invalidateTags([{ type: 'playlist', id: 'LIST' }]));
    return;
  }
  dispatch(
    playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
      adapter.setOne(draft, keepLocalEdit(draft, result.data));
    }),
  );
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
  (playlist, { dispatch, getState }) => {
    // A remote deletion can arrive while a change is waiting to be sent.
    const data = selectPlaylistData(getState()).data;
    const edit = data?.editing[playlist.id];
    if (data && (!data.entities[playlist.id] || (edit !== 'rename' && edit !== 'content'))) return;
    void dispatch(
      playlistApi.endpoints.updatePlaylist.initiate(data?.entities[playlist.id] ?? playlist),
    );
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
