import { createEntityAdapter, type EntityState } from '@reduxjs/toolkit';
import { createApi } from '@reduxjs/toolkit/query/react';

import baseQuery from '../../common/authBaseQuery';

import type { Player } from '/@common/video';

import createDebouncedAsyncThunk from '../../common/createDebouncedAsyncThunk';
import type { AppThunkConfig, RootState } from '../store';
import { sourceId } from '../utils';

export const playerAdapter = createEntityAdapter<Player>();

export const { selectAll: selectPlayers, selectById: selectPlayer } = playerAdapter.getSelectors();

// Keep save state per player and out of the object sent to the host.
type PlayerEdit = 'draft' | { requestId: string } | { untilRead: string };
type PlayerCache = EntityState<Player, number> & { editing: Partial<Record<number, PlayerEdit>> };

function keepNewerPlayback(previous: Player, local: Player, saved: Player): Player {
  // Observations and playlist removal can change playback without another player PUT.
  if (local.playlistId === previous.playlistId && local.current === previous.current) return saved;
  return { ...saved, playlistId: local.playlistId, current: local.current };
}

const defaultPlayer: Omit<Player, 'id'> = {
  name: 'Новый плеер',
  width: 320,
  height: 240,
  // current: 0,
};

const playerApi = createApi({
  baseQuery,
  reducerPath: 'playerApi',
  tagTypes: ['player'],
  endpoints: build => ({
    getPlayers: build.query<PlayerCache, void>({
      query: () => 'player',
      providesTags: ['player'],
      transformResponse: (response: Player[]) =>
        playerAdapter.addMany(playerAdapter.getInitialState({ editing: {} }), response),
      merge(draft, incoming, { requestId }) {
        const editing = Object.keys(draft.editing);
        if (!editing.length) return incoming;
        const entities = { ...incoming.entities };
        for (const id of editing.map(Number)) {
          const edit = draft.editing[id];
          const local = draft.entities[id];
          if (typeof edit === 'object' && 'untilRead' in edit) {
            delete draft.editing[id];
            if (edit.untilRead !== requestId) continue;
          }
          if (local && entities[id]) entities[id] = local;
          else delete draft.editing[id];
        }
        draft.ids = incoming.ids;
        draft.entities = entities;
      },
    }),
    // getPlayer: build.query<Player, number>({
    //   query: id => `/player/${id}`,
    // }),
    observePlayer: build.mutation<void, Pick<Player, 'id' | 'current'>>({
      async queryFn(body, _api, _extra, query) {
        const result = await query({ url: '/player-observation', method: 'PUT', body });
        // Unknown older hosts may lack this endpoint. Never turn telemetry into a command.
        if (result.error && result.error.status !== 404) return { error: result.error };
        return { data: undefined };
      },
    }),
    updatePlayer: build.mutation<Player, Player>({
      query: player => ({
        url: '/player',
        method: 'PUT',
        body: player,
      }),
      async onQueryStarted(player, { dispatch, getState, queryFulfilled, requestId }) {
        const { id } = player;
        const before = selectPlayersData(getState() as RootState);
        // A debounced command already updated the cache. A direct mutation has not.
        const previous =
          before.data?.editing[id] === 'draft' ? player : (before.data?.entities[id] ?? player);
        dispatch(
          playerApi.util.updateQueryData('getPlayers', undefined, draft => {
            draft.editing[id] = { requestId };
          }),
        );
        const result = await queryFulfilled.catch(() => undefined);
        const read = selectPlayersData(getState() as RootState);
        const edit = read.data?.editing[id];
        if (typeof edit !== 'object' || !('requestId' in edit) || edit.requestId !== requestId)
          return;
        const saved = result?.data;
        dispatch(
          playerApi.util.updateQueryData('getPlayers', undefined, draft => {
            delete draft.editing[id];
            const local = draft.entities[id];
            if (saved?.id !== id || !local) return;
            playerAdapter.setOne(draft, keepNewerPlayback(previous, local, saved));
            // Protect only the read that preceded this PUT. A delayed socket refresh is newer.
            if (read.isLoading && read.requestId === before.requestId)
              draft.editing[id] = { untilRead: read.requestId };
          }),
        );
        if (saved?.id !== id && read.data?.entities[id])
          dispatch(playerApi.util.invalidateTags(['player']));
      },
    }),
    createPlayer: build.mutation<Player, Partial<Player>>({
      query: player => ({
        url: '/player',
        method: 'POST',
        body: { ...defaultPlayer, ...player },
      }),
      onQueryStarted(_, { dispatch, queryFulfilled }) {
        void queryFulfilled.then(({ data: player }) => {
          dispatch(
            playerApi.util.updateQueryData('getPlayers', undefined, draft => {
              playerAdapter.setOne(draft, player);
            }),
          );
        });
      },
    }),
    deletePlayer: build.mutation<void, number>({
      query: id => ({
        url: `/player/${id}`,
        method: 'DELETE',
      }),
      onQueryStarted(id, { dispatch, queryFulfilled }) {
        const patchResult = dispatch(
          playerApi.util.updateQueryData('getPlayers', undefined, draft => {
            playerAdapter.removeOne(draft, id);
          }),
        );
        queryFulfilled.catch(patchResult.undo);
      },
    }),
    stopPlayer: build.mutation<void, void>({
      query: () => ({
        url: `/player/${sourceId}/stop`,
        method: 'PUT',
      }),
    }),
    setPlayerOutputVisibility: build.mutation<void, boolean>({
      query: visible => ({
        url: `/player/${sourceId}/output`,
        method: 'PUT',
        body: { visible },
      }),
    }),
  }),
});

const selectPlayersData = playerApi.endpoints.getPlayers.select();

export const usePlayers = () =>
  playerApi.useGetPlayersQuery(undefined, {
    selectFromResult: ({ data, ...other }) => ({
      players: data && selectPlayers(data),
      ...other,
    }),
    // pollingInterval: 5000,
  });

export const usePlayer = (id?: number | null) =>
  playerApi.useGetPlayersQuery(undefined, {
    skip: !id,
    selectFromResult: ({ data, ...other }) => ({
      player: data && id ? selectPlayer(data, id) : undefined,
      ...other,
    }),
  });

export const {
  useGetPlayersQuery,
  useUpdatePlayerMutation,
  useCreatePlayerMutation,
  useDeletePlayerMutation,
  useSetPlayerOutputVisibilityMutation,
} = playerApi;

export const debouncedUpdatePlayer = createDebouncedAsyncThunk<void, Player, AppThunkConfig>(
  'playerApi/pendingUpdate',
  (player, { dispatch }) => {
    void dispatch(playerApi.endpoints.updatePlayer.initiate(player));
  },
  200,
  { selectId: player => player.id, maxWait: 500 },
);

export default playerApi;
