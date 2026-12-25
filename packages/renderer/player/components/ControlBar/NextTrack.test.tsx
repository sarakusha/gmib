import { configureStore } from '@reduxjs/toolkit';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import playerApi from '../../api/player';
import playlistApi from '../../api/playlists';
import { playerNext } from '../../api/updatePlayer';
import type { AppDispatch } from '../../store';
import current, { setPlaybackState, setPosition } from '../../store/currentSlice';
import NextTrack from './NextTrack';

const transport = vi.hoisted(() => vi.fn());
vi.mock('../../../common/authBaseQuery', () => ({ default: transport }));
vi.mock('../../store', async () => import('react-redux'));

const makeStore = () =>
  configureStore({
    reducer: { current, playerApi: playerApi.reducer, playlistApi: playlistApi.reducer },
    middleware: getDefault => getDefault().concat(playerApi.middleware, playlistApi.middleware),
  });

const seek = vi.fn();
const player = { id: 1, name: 'Зал', playlistId: 7, current: 'a', autoPlay: false };
let store: ReturnType<typeof makeStore>;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('mediaStream', { seek });
  seek.mockClear();
  transport.mockReset();
  store = makeStore();
  store.dispatch(setPlaybackState('paused'));
  store.dispatch(setPosition(12));
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  store.dispatch(playerApi.util.resetApiState());
  store.dispatch(playlistApi.util.resetApiState());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function renderNext(playlistId: number | null, ids?: string[]) {
  transport.mockResolvedValueOnce({ data: [{ ...player, playlistId }] });
  await store.dispatch(playerApi.endpoints.getPlayers.initiate()).unwrap();
  if (ids) {
    const items = ids.map(id => ({ id, md5: id }));
    transport.mockResolvedValueOnce({ data: [{ id: 7, name: 'Утро', flags: 0, items }] });
    await store.dispatch(playlistApi.endpoints.getPlaylists.initiate()).unwrap();
  }
  transport.mockClear();
  act(() => {
    root.render(
      <Provider store={store}>
        <NextTrack />
      </Provider>,
    );
  });
  return container.querySelector('button')!;
}

it.each([
  { reason: 'unassigned', playlistId: null, ids: ['a'] },
  { reason: 'not loaded', playlistId: 7, ids: undefined },
  { reason: 'missing', playlistId: 8, ids: ['a'] },
  { reason: 'empty', playlistId: 7, ids: [] },
])(
  'disables Next and ignores direct commands when the playlist is $reason',
  async ({ playlistId, ids }) => {
    const button = await renderNext(playlistId, ids);
    expect(button.disabled).toBe(true);
    const selectPlayers = playerApi.endpoints.getPlayers.select();
    const before = store.getState();
    await act(async () => {
      (store.dispatch as AppDispatch)(playerNext());
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(selectPlayers(store.getState()).data).toBe(selectPlayers(before).data);
    expect(store.getState().current).toBe(before.current);
    expect(seek).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  },
);

it('rechecks the active playlist when its last item is removed', async () => {
  const button = await renderNext(7, ['a']);
  expect(button.disabled).toBe(false);
  await act(async () => {
    store.dispatch(
      playlistApi.util.updateQueryData('getPlaylists', undefined, draft => {
        draft.entities[7].items = [];
      }),
    );
    (store.dispatch as AppDispatch)(playerNext());
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(button.disabled).toBe(true);
  expect(store.getState().current).toMatchObject({ playbackState: 'paused', position: 12 });
  expect(transport).not.toHaveBeenCalled();
  expect(seek).not.toHaveBeenCalled();
});

it.each([
  { ids: ['a', 'b'], next: 'b' },
  { ids: ['b', 'a'], next: 'b' },
  { ids: ['a'], next: 'a' },
])('plays $next after a in $ids', async ({ ids, next }) => {
  const button = await renderNext(7, ids);
  expect(button.disabled).toBe(false);
  const saved = { ...player, current: next, autoPlay: true };
  transport.mockResolvedValueOnce({ data: saved });
  await act(async () => {
    button.click();
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(transport).toHaveBeenCalledOnce();
  expect(transport.mock.calls[0][0]).toEqual({ url: '/player', method: 'PUT', body: saved });
  expect(store.getState().current.playbackState).toBe('playing');
  if (ids.length === 1) {
    expect(seek).toHaveBeenCalledExactlyOnceWith(0);
    expect(store.getState().current.position).toBe(0);
  } else {
    expect(seek).not.toHaveBeenCalled();
  }
});
