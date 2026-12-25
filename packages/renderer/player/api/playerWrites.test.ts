import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type * as Remote from '/@common/remote';
import type { Player } from '/@common/video';
import type { AppDispatch } from '../store';
import playerApi, { playerAdapter } from './player';
import playlistApi from './playlists';
import updatePlayer from './updatePlayer';

const transport = vi.hoisted(() => vi.fn());
const connection = vi.hoisted(() => ({ remote: false, version: '' }));
vi.mock('../../common/authBaseQuery', () => ({ default: transport }));
vi.mock('/@common/remote', async importOriginal => ({
  ...(await importOriginal<typeof Remote>()),
  get isRemoteSession() {
    return connection.remote;
  },
  get version() {
    return connection.version;
  },
}));

const makeStore = () =>
  configureStore({
    reducer: { playerApi: playerApi.reducer, playlistApi: playlistApi.reducer },
    middleware: getDefault => getDefault().concat(playerApi.middleware, playlistApi.middleware),
  });

const first: Player = { id: 1, name: 'Зал', playlistId: 7, current: 'a' };
const second: Player = { id: 2, name: 'Вход' };
const failure = { error: { status: 500 } };
let store: ReturnType<typeof makeStore>;
let dispatch: AppDispatch;
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const read = (id = 1) =>
  playerApi.endpoints.getPlayers.select()(store.getState()).data?.entities[id];
const rename = (name: string, id = 1) => dispatch(updatePlayer(id, prev => ({ ...prev, name })));

beforeEach(async () => {
  vi.useFakeTimers();
  transport.mockReset();
  store = makeStore();
  dispatch = store.dispatch as AppDispatch;
  connection.remote = false;
  connection.version = '';
  transport.mockResolvedValueOnce({ data: [first, second] });
  await store.dispatch(playerApi.endpoints.getPlayers.initiate()).unwrap();
  transport.mockClear();
});

afterEach(() => {
  store.dispatch(playerApi.util.resetApiState());
  store.dispatch(playlistApi.util.resetApiState());
  vi.useRealTimers();
});

it('applies the saved name without a socket echo while another player has a draft', async () => {
  const put = Promise.withResolvers<unknown>();
  const saved = { ...first, name: 'Вход-1' };
  transport
    .mockReturnValueOnce(put.promise)
    .mockResolvedValueOnce({ data: { ...second, name: 'B' } });
  rename('Вход');
  await tick(200);
  rename('B', 2);
  put.resolve({ data: saved });
  await tick();
  expect(read()).toEqual(saved);
  expect(read(2)?.name).toBe('B');
  expect(transport.mock.calls[0][0]).toEqual({
    url: '/player',
    method: 'PUT',
    body: { ...first, name: 'Вход' },
  });
  await tick(200);
  expect(transport).toHaveBeenCalledTimes(2);
});

it.each(['draft', 'pending', 'saved'])(
  'ignores a stale reply while the next edit is %s',
  async phase => {
    const old = Promise.withResolvers<unknown>();
    const latest = Promise.withResolvers<unknown>();
    transport.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    rename('A');
    await tick(200);
    rename('B');
    if (phase !== 'draft') await tick(200);
    const saved = { ...first, name: 'B-1' };
    if (phase === 'saved') {
      latest.resolve({ data: saved });
      await tick();
    }
    old.resolve({ data: { ...first, name: 'A-1' } });
    await tick();
    expect(read()?.name).toBe(phase === 'saved' ? 'B-1' : 'B');
    if (phase === 'draft') await tick(200);
    latest.resolve({ data: saved });
    await tick();
    expect(read()).toEqual(saved);
    expect(transport).toHaveBeenCalledTimes(2);
  },
);

it('ignores a stale failure after the next PUT has started', async () => {
  const old = Promise.withResolvers<unknown>();
  const latest = Promise.withResolvers<unknown>();
  transport
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(latest.promise)
    .mockResolvedValue({ data: [first] });
  rename('A');
  await tick(200);
  rename('B');
  await tick(200);
  old.resolve(failure);
  await tick();
  expect(read()?.name).toBe('B');
  latest.resolve({ data: { ...first, name: 'B' } });
  await tick();
  expect(transport).toHaveBeenCalledTimes(2);
});

it('reloads once after a current failure without replaying the command', async () => {
  transport.mockResolvedValueOnce(failure).mockResolvedValueOnce({ data: [first, second] });
  rename('A');
  await tick(1000);
  expect(read()).toEqual(first);
  expect(transport.mock.calls.map(([request]) => request)).toEqual([
    { url: '/player', method: 'PUT', body: { ...first, name: 'A' } },
    'player',
  ]);
});

it('refreshes the requested player if a reply belongs to a different player', async () => {
  transport
    .mockResolvedValueOnce({ data: { ...second, name: 'C' } })
    .mockResolvedValueOnce({ data: [first, second] });
  rename('A');
  await tick(500);
  expect(read()).toEqual(first);
  expect(read(2)).toEqual(second);
  expect(transport).toHaveBeenCalledTimes(2);
});

it('accepts a socket refresh started after the pending save completed', async () => {
  const put = Promise.withResolvers<unknown>();
  const refresh = Promise.withResolvers<unknown>();
  transport.mockReturnValueOnce(put.promise).mockReturnValueOnce(refresh.promise);
  rename('A');
  await tick(200);
  dispatch(playerApi.util.invalidateTags(['player']));
  expect(transport).toHaveBeenCalledTimes(1);
  put.resolve({ data: { ...first, name: 'A-1' } });
  await tick();
  expect(read()?.name).toBe('A-1');
  expect(transport).toHaveBeenCalledTimes(2);
  refresh.resolve({ data: [{ ...first, name: 'C' }] });
  await tick();
  expect(read()?.name).toBe('C');
});

it('accepts a new playback assignment sent directly by a mutation', async () => {
  const saved = { ...first, playlistId: 8, current: 'c' };
  transport.mockResolvedValueOnce({ data: saved });
  await store.dispatch(playerApi.endpoints.updatePlayer.initiate(saved)).unwrap();
  expect(read()).toEqual(saved);
});

it('protects the next draft during recovery but accepts changes to another player', async () => {
  const get = Promise.withResolvers<unknown>();
  transport
    .mockResolvedValueOnce(failure)
    .mockReturnValueOnce(get.promise)
    .mockResolvedValueOnce({ data: { ...first, name: 'B' } });
  rename('A');
  await tick(200);
  rename('B');
  get.resolve({ data: [first, { ...second, name: 'C' }] });
  await tick();
  expect(read()?.name).toBe('B');
  expect(read(2)?.name).toBe('C');
  await tick(200);
  expect(read()?.name).toBe('B');
});

it('keeps the saved name when an older read finishes late and accepts the following refresh', async () => {
  const get = Promise.withResolvers<unknown>();
  const saved = { ...first, name: 'Вход-1' };
  transport
    .mockReturnValueOnce(get.promise)
    .mockResolvedValueOnce({ data: saved })
    .mockResolvedValueOnce({ data: [first] });
  const refresh = () =>
    store
      .dispatch(playerApi.endpoints.getPlayers.initiate(undefined, { forceRefetch: true }))
      .unwrap();
  const older = refresh();
  rename('Вход');
  await tick(200);
  get.resolve({ data: [first, { ...second, name: 'C' }] });
  await older;
  expect(read()).toEqual(saved);
  expect(read(2)?.name).toBe('C');
  await refresh();
  expect(read()).toEqual(first);
});

it.each([null, '5.7.4', '5.8.0'])(
  'keeps the newer playback observation for host %s',
  async version => {
    connection.remote = version !== null;
    connection.version = version ?? '';
    const put = Promise.withResolvers<unknown>();
    transport.mockReturnValueOnce(put.promise).mockResolvedValueOnce({ data: undefined });
    rename('Вход');
    await tick(200);
    dispatch(updatePlayer(1, prev => ({ ...prev, current: 'b' }), true));
    await tick();
    put.resolve({ data: { ...first, name: 'Вход-1' } });
    await tick(500);
    expect(read()).toEqual({ ...first, name: 'Вход-1', current: 'b' });
    expect(transport.mock.calls[1][0]).toEqual({
      url: '/player-observation',
      method: 'PUT',
      body: { id: 1, current: 'b' },
    });
    expect(transport).toHaveBeenCalledTimes(2);
  },
);

it('uses the existing full update for observations on a 5.7.3 host', async () => {
  connection.remote = true;
  connection.version = '5.7.3';
  const player = { ...first, current: 'b' };
  transport.mockResolvedValueOnce({ data: player });
  dispatch(updatePlayer(1, () => player, true));
  await tick(200);
  expect(transport.mock.calls[0][0]).toEqual({ url: '/player', method: 'PUT', body: player });
  expect(transport).toHaveBeenCalledTimes(1);
});

it('does not undo a runtime-only item change or a playlist removal', async () => {
  for (const changes of [{ current: 'b' }, { playlistId: null, current: undefined }]) {
    const put = Promise.withResolvers<unknown>();
    transport.mockReturnValueOnce(put.promise);
    rename('Вход');
    await tick(200);
    dispatch(
      playerApi.util.updateQueryData('getPlayers', undefined, draft => {
        playerAdapter.updateOne(draft, { id: 1, changes });
      }),
    );
    put.resolve({ data: { ...first, name: 'Вход-1' } });
    await tick();
    expect(read()).toEqual({ ...first, name: 'Вход-1', ...changes });
  }
});

it('accepts a corrected current item for an unchanged player', async () => {
  const saved = { ...first, current: 'b' };
  transport.mockResolvedValueOnce({ data: saved });
  dispatch(updatePlayer(1, player => player));
  await tick(200);
  expect(read()).toEqual(saved);
  expect(transport.mock.calls[0][0].body).toEqual(first);
});

it('never restores a deleted player from a late PUT', async () => {
  const put = Promise.withResolvers<unknown>();
  transport.mockReturnValueOnce(put.promise).mockResolvedValueOnce({ data: undefined });
  rename('Вход');
  await tick(200);
  await store.dispatch(playerApi.endpoints.deletePlayer.initiate(1)).unwrap();
  put.resolve({ data: { ...first, name: 'Вход-1' } });
  await tick();
  expect(read()).toBeUndefined();
});
