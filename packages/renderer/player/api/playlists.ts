import { createEntityAdapter, type EntityState } from '@reduxjs/toolkit';
import { createApi } from '@reduxjs/toolkit/query/react';
import type { SetStateAction } from 'react';

import type { CreatePlaylist, InsertMedia, Playlist, RemoveMedia } from '/@common/playlist';
import type { Player } from '/@common/video';

import baseQuery from '../../common/authBaseQuery';
import createDebouncedAsyncThunk from '../../common/createDebouncedAsyncThunk';
import type { AppThunk, AppThunkConfig, RootState } from '../store';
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

const playlistApi = createApi({
  refetchOnReconnect: true,
  baseQuery,
  reducerPath: 'playlistApi',
  tagTypes: ['playlist'],
  endpoints: build => ({
    getPlaylists: build.query<EntityState<Playlist, number>, void>({
      query: () => 'playlist',
      transformResponse: (response: Playlist[]) =>
        adapter.addMany(adapter.getInitialState(), response),
      providesTags: result =>
        result
          ? [
              { type: 'playlist' as const, id: 'LIST' },
              ...result.ids.map(id => ({ type: 'playlist' as const, id })),
            ]
          : [{ type: 'playlist' as const, id: 'LIST' }],
      async onQueryStarted(_, { queryFulfilled, getState, dispatch }) {
        // An interrupted read leaves the current selection intact until reconnect.
        const result = await queryFulfilled.catch(() => undefined);
        if (!result) return;
        const { data: playlistData } = result;
        if (playlistData.ids.length > 0) {
          const state = getState() as RootState;
          const currentPlaylist = selectCurrentPlaylist(state);
          const playerData = selectPlayerData(state).data;
          let currentPlayer: Player | undefined;
          if (playerData) {
            currentPlayer = selectPlayer(playerData, sourceId);
          }
          if (currentPlaylist == null) {
            const [first] = playlistData.ids;
            dispatch(setCurrentPlaylist(currentPlayer?.playlistId ?? first));
          }
        }
      },
    }),
    createPlaylist: build.mutation<Playlist, CreatePlaylist>({
      query: create => ({
        url: 'playlist',
        method: 'POST',
        body: create,
      }),
      async onQueryStarted(create, { dispatch, queryFulfilled }) {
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
      async onQueryStarted(playlist, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;

          if (!debouncedUpdatePlaylist.pending) {
            dispatch(
              playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
                adapter.setOne(draft, data);
              }),
            );
          }
        } catch {
          void dispatch(
            playlistApi.endpoints.getPlaylists.initiate(undefined, {
              subscribe: false,
              forceRefetch: true,
            }),
          );
        }
      },
    }),
    insertMedia: build.mutation<Playlist, InsertMedia>({
      query: ({ id, insert }) => ({
        url: `playlist/${id}`,
        method: 'PATCH',
        body: { insert },
      }),
      async onQueryStarted(_, { dispatch, queryFulfilled }) {
        const { data } = await queryFulfilled;
        dispatch(
          playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
            adapter.setOne(draft, data);
          }),
        );
      },
    }),
    removeMedia: build.mutation<Playlist, RemoveMedia>({
      query: ({ id, itemId }) => ({
        url: `playlist/${id}`,
        method: 'PATCH',
        body: { remove: itemId },
      }),
      onQueryStarted({ id, itemId }, { dispatch, queryFulfilled }) {
        const patchResult = dispatch(
          playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
            const playlist = selectPlaylistById(draft, id);
            if (playlist) {
              const items = playlist.items.filter(item => item.id !== itemId);
              adapter.updateOne(draft, { id, changes: { items } });
            }
          }),
        );
        queryFulfilled
          .then(({ data }) => {
            dispatch(
              playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
                adapter.setOne(draft, data);
              }),
            );
          })
          .catch(patchResult.undo);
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

const debouncedUpdatePlaylist = createDebouncedAsyncThunk<void, Playlist, AppThunkConfig>(
  'playlistApi/pendingUpdate',
  (playlist, { dispatch }) => {
    void dispatch(playlistApi.endpoints.updatePlaylist.initiate(playlist));
  },
  200,
  { maxWait: 1000, selectId: ({ id }) => id },
);

export const updatePlaylist =
  (id: number | null, update: SetStateAction<Playlist>): AppThunk =>
  dispatch => {
    if (id == null) return;
    dispatch(
      playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
        const prev = selectPlaylistById(draft, id);
        if (!prev) throw new Error(`Unknown playlist: ${id}`);
        const playlist = typeof update === 'function' ? update(prev) : update;
        adapter.setOne(draft, playlist);
        void dispatch(debouncedUpdatePlaylist(playlist));
      }),
    );
  };

export const moveItem =
  (id: number, from: number, to: number): AppThunk =>
  dispatch => {
    if (id == null) return;
    dispatch(
      playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
        const prev = selectPlaylistById(draft, id);
        if (!prev) throw new Error(`Unknown playlist: ${id}`);
        const { items, ...other } = prev;
        const newItems = [...items];
        const [item] = newItems.splice(from, 1);
        if (!item) return;
        newItems.splice(to, 0, item);
        adapter.setOne(draft, { items: newItems, ...other });
      }),
    );
  };

export default playlistApi;
