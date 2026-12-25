import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Playlist } from '/@common/playlist';
import type * as Remote from '/@common/remote';
import type { AppDispatch } from '../store';
import current, { setCurrentPlaylist } from '../store/currentSlice';
import playerApi from './player';
import playlistApi, { moveItem, updatePlaylist } from './playlists';
import { connectPlayerEvents } from './updatePlayer';

const transport = vi.hoisted(() => vi.fn());
const snackbar = vi.hoisted(() => vi.fn());
vi.mock('notistack', () => ({ enqueueSnackbar: snackbar }));
const connection = vi.hoisted(() => ({ remote: false, version: undefined as string | undefined }));
vi.mock('../../common/authBaseQuery', () => ({ default: transport }));
vi.mock('/@common/remote', async importOriginal => ({
  ...(await importOriginal<typeof Remote>()),
  get isRemoteSession() {
    return connection.remote;
  },
  get host() {
    return connection.remote ? 'remote.example' : 'localhost';
  },
  get version() {
    return connection.version;
  },
}));

const makeStore = () =>
  configureStore({
    reducer: { current, playlistApi: playlistApi.reducer, playerApi: playerApi.reducer },
    middleware: getDefault => getDefault().concat(playlistApi.middleware, playerApi.middleware),
  });
const list = (id: number, name = 'list'): Playlist => ({
  id,
  name,
  flags: 0,
  items: [
    { id: 'a', md5: 'one' },
    { id: 'b', md5: 'two' },
  ],
});

let store: ReturnType<typeof makeStore>;
let dispatch: AppDispatch;
let disconnect: () => void;
let socket: WebSocket;
const notify = (event = 'playlist') =>
  socket.onmessage?.(
    new MessageEvent('message', {
      data: JSON.stringify({ event, data: [0] }),
    }),
  );
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const read = () => playlistApi.endpoints.getPlaylists.select()(store.getState()).data;
const selected = () => store.getState().current.playlist;
const open = async (rows = [list(1)]) => {
  transport.mockResolvedValueOnce({ data: rows });
  await store.dispatch(playlistApi.endpoints.getPlaylists.initiate()).unwrap();
  transport.mockClear();
};
beforeEach(() => {
  vi.useFakeTimers();
  transport.mockReset();
  snackbar.mockReset();
  store = makeStore();
  dispatch = store.dispatch as AppDispatch;
  connection.remote = false;
  connection.version = undefined;
  socket = { close: vi.fn(), send: vi.fn() } as unknown as WebSocket;
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor() {
        return socket;
      }
    },
  );
  disconnect = connectPlayerEvents(dispatch);
});
afterEach(() => {
  disconnect();
  store.dispatch(playlistApi.util.resetApiState());
  store.dispatch(playerApi.util.resetApiState());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('refreshes once more for a burst of events during an older read', async () => {
  await open();
  const old = Promise.withResolvers<unknown>();
  transport.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: [list(1, 'last')] });
  notify();
  notify();
  notify();
  expect(transport).toHaveBeenCalledTimes(1);
  old.resolve({ data: [list(1, 'first')] });
  await tick();
  expect(transport).toHaveBeenCalledTimes(2);
  expect(read()?.entities[1].name).toBe('last');
});

it('refreshes after an event during the initial request even when that request fails', async () => {
  const initial = Promise.withResolvers<unknown>();
  transport.mockReturnValueOnce(initial.promise).mockResolvedValueOnce({ data: [list(5)] });
  void store.dispatch(playlistApi.endpoints.getPlaylists.initiate());
  notify();
  initial.resolve({ error: { status: 500 } });
  await tick();
  expect(selected()).toBe(5);
  expect(transport).toHaveBeenCalledTimes(2);
});

it('reconciles an assigned player if deletion arrives during a player read', async () => {
  const old = Promise.withResolvers<unknown>();
  transport.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: [{ id: 1 }] });
  void store.dispatch(playerApi.endpoints.getPlayers.initiate());
  notify('player');
  notify('player');
  old.resolve({ data: [{ id: 1, playlistId: 7 }] });
  await tick();
  expect(transport).toHaveBeenCalledTimes(2);
  expect(playerApi.endpoints.getPlayers.select()(store.getState()).data?.entities[1]).toEqual({
    id: 1,
  });
});

it('keeps unsent edits while updating other playlists and never sends draft metadata', async () => {
  await open([list(1), list(2)]);
  const mine = list(1, 'mine');
  dispatch(updatePlaylist(1, mine));
  transport
    .mockResolvedValueOnce({ data: [list(1), list(2, 'new')] })
    .mockResolvedValueOnce({ data: mine });
  notify();
  await tick(199);
  expect(read()?.entities[1]).toEqual(mine);
  expect(read()?.entities[2].name).toBe('new');
  await tick(1);
  expect(transport.mock.calls[1][0]).toEqual({ url: 'playlist', method: 'PUT', body: mine });
  transport.mockResolvedValueOnce({ data: [list(1, 'remote')] });
  notify();
  await tick();
  expect(read()?.entities[1].name).toBe('remote');
});

it('keeps a reordered list until the end of drag and saves that order', async () => {
  await open();
  dispatch(moveItem(1, 0, 1));
  transport.mockResolvedValueOnce({ data: [list(1)] });
  notify();
  await tick();
  const reordered = { ...list(1), items: list(1).items.reverse() };
  expect(read()?.entities[1]).toEqual(reordered);
  transport.mockResolvedValueOnce({ data: reordered });
  dispatch(updatePlaylist(1, previous => previous));
  await tick(200);
  expect(transport.mock.calls[1][0].body).toEqual(reordered);
});

it('sends a pending rename with the latest items received from another editor', async () => {
  await open();
  const updated = { ...list(1), items: list(1).items.slice(1) };
  const renamed = { ...updated, name: 'mine' };
  dispatch(updatePlaylist(1, previous => ({ ...previous, name: 'mine' })));
  transport.mockResolvedValueOnce({ data: [updated] }).mockResolvedValueOnce({ data: renamed });
  notify();
  await tick(200);
  expect(transport.mock.calls[1][0].body).toEqual(renamed);
  expect(read()?.entities[1]).toEqual(renamed);
});

it('coalesces echoes during a PUT without replacing a newer local edit', async () => {
  await open();
  const put = Promise.withResolvers<unknown>();
  transport.mockReturnValueOnce(put.promise).mockResolvedValueOnce({ data: [list(1, 'first')] });
  dispatch(updatePlaylist(1, list(1, 'first')));
  await tick(200);
  notify();
  notify();
  dispatch(updatePlaylist(1, list(1, 'second')));
  expect(transport).toHaveBeenCalledTimes(1);
  put.resolve({ data: list(1, 'first') });
  await tick();
  expect(read()?.entities[1].name).toBe('second');
  transport.mockResolvedValueOnce({ data: list(1, 'second') });
  await tick(200);
  expect(transport.mock.calls[2][0].body.name).toBe('second');
});

it('does not let a GET started before the edit replace it after the save', async () => {
  await open();
  const old = Promise.withResolvers<unknown>();
  const mine = list(1, 'mine');
  transport
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ data: mine })
    .mockResolvedValueOnce({ data: [mine] });
  notify();
  dispatch(updatePlaylist(1, mine));
  await tick(200);
  old.resolve({ data: [list(1)] });
  await tick();
  expect(read()?.entities[1].name).toBe('mine');
  expect(transport.mock.calls.map(([arg]) => arg.method ?? arg)).toEqual([
    'playlist',
    'PUT',
    'playlist',
  ]);
});

it('recovers the stored value after a rejected edit without retrying the write', async () => {
  await open();
  transport
    .mockResolvedValueOnce({ error: { status: 500 } })
    .mockResolvedValueOnce({ data: [list(1)] });
  dispatch(updatePlaylist(1, list(1, 'mine')));
  await tick(200);
  expect(read()?.entities[1].name).toBe('list');
  expect(transport).toHaveBeenCalledTimes(2);
});

it('preserves a valid selection and falls back to the assigned playlist, first remaining or none', async () => {
  transport.mockResolvedValueOnce({ data: [{ id: 1, playlistId: 2 }] });
  await store.dispatch(playerApi.endpoints.getPlayers.initiate()).unwrap();
  await open([list(1), list(2)]);
  dispatch(setCurrentPlaylist(1));
  for (const [rows, expected] of [
    [[list(3), list(1), list(2)], 1],
    [[list(3), list(2)], 2],
    [[list(3)], 3],
    [[], null],
  ] as const) {
    transport.mockResolvedValueOnce({ data: rows });
    notify();
    await tick();
    expect(selected()).toBe(expected);
  }
  expect(transport.mock.calls.every(([arg]) => arg === 'playlist')).toBe(true);
});

it('keeps the previous selection when a read is interrupted', async () => {
  await open([list(7)]);
  transport.mockResolvedValueOnce({ error: { status: 'FETCH_ERROR' } });
  notify();
  await tick();
  expect(selected()).toBe(7);
});

it('drops an unsent rename if another editor deletes the playlist', async () => {
  await open([list(1), list(2)]);
  dispatch(updatePlaylist(1, list(1, 'mine')));
  transport.mockResolvedValueOnce({ data: [list(2)] });
  notify();
  await tick(250);
  expect(read()?.ids).toEqual([2]);
  expect(selected()).toBe(2);
  expect(transport).toHaveBeenCalledTimes(1);
});

it('shows the unique name from PUT on an older host without an echo or another GET', async () => {
  disconnect();
  connection.remote = true;
  connection.version = '5.7.7';
  disconnect = connectPlayerEvents(dispatch);
  socket.onopen?.(new Event('open'));
  await open([list(1, 'Morning'), list(2)]);
  dispatch(setCurrentPlaylist(2));
  const saved = list(2, 'Morning-1');
  transport.mockResolvedValueOnce({ data: saved });
  dispatch(updatePlaylist(2, list(2, 'Morning')));
  await tick(1000);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(read()?.entities[2]).toEqual(saved);
  expect(read()?.entities[1].name).toBe('Morning');
  expect(selected()).toBe(2);
});

it.each(['success', 'failure'])(
  'waits for the first PUT to return %s before sending the newer edit',
  async outcome => {
    await open();
    const first = Promise.withResolvers<unknown>();
    const saved = list(1, 'second-1');
    transport
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ data: saved })
      .mockResolvedValueOnce({ data: [list(1, 'stale')] });
    dispatch(updatePlaylist(1, list(1, 'first')));
    await tick(200);
    dispatch(updatePlaylist(1, list(1, 'second')));
    await tick(200);
    expect(transport).toHaveBeenCalledTimes(1);
    first.resolve(
      outcome === 'success' ? { data: list(1, 'first-1') } : { error: { status: 500 } },
    );
    await tick();
    expect(transport).toHaveBeenCalledTimes(2);
    expect(read()?.entities[1]).toEqual(saved);
  },
);

it('applies a reply while a different playlist is waiting to be saved', async () => {
  await open([list(1), list(2)]);
  const first = Promise.withResolvers<unknown>();
  transport.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ data: list(2, 'B-1') });
  dispatch(updatePlaylist(1, list(1, 'A')));
  await tick(200);
  dispatch(updatePlaylist(2, list(2, 'B')));
  first.resolve({ data: list(1, 'A-1') });
  await tick();
  expect(read()?.entities[1].name).toBe('A-1');
  expect(read()?.entities[2].name).toBe('B');
  await tick(200);
  expect(read()?.entities[2].name).toBe('B-1');
});

it('preserves a drag that began after a PUT was sent', async () => {
  await open();
  const put = Promise.withResolvers<unknown>();
  transport.mockReturnValueOnce(put.promise);
  dispatch(updatePlaylist(1, list(1, 'first')));
  await tick(200);
  dispatch(moveItem(1, 0, 1));
  put.resolve({ data: list(1, 'first-1') });
  await tick();
  expect(read()?.entities[1].items.map(item => item.id)).toEqual(['b', 'a']);
});

it('sends an item removal only after the earlier PUT has finished', async () => {
  await open();
  const put = Promise.withResolvers<unknown>();
  const changed = { ...list(1, 'first-1'), items: list(1).items.slice(1) };
  transport.mockReturnValueOnce(put.promise).mockResolvedValueOnce({ data: changed });
  dispatch(updatePlaylist(1, list(1, 'first')));
  await tick(200);
  const removing = store.dispatch(
    playlistApi.endpoints.removeMedia.initiate({ id: 1, itemId: 'a' }),
  );
  expect(transport).toHaveBeenCalledTimes(1);
  put.resolve({ data: list(1, 'first-1') });
  await removing.unwrap();
  await tick();
  expect(read()?.entities[1]).toEqual(changed);
});

it('reads the saved playlist once if an overlapping item change fails', async () => {
  await open();
  const put = Promise.withResolvers<unknown>();
  const saved = list(1, 'Morning-1');
  transport
    .mockReturnValueOnce(put.promise)
    .mockResolvedValueOnce({ error: { status: 500 } })
    .mockResolvedValueOnce({ data: [saved] });
  dispatch(updatePlaylist(1, list(1, 'Morning')));
  await tick(200);
  const removing = store.dispatch(
    playlistApi.endpoints.removeMedia.initiate({ id: 1, itemId: 'a' }),
  );
  put.resolve({ data: saved });
  await removing;
  await tick();
  expect(read()?.entities[1]).toEqual(saved);
  expect(transport.mock.calls.map(([arg]) => arg.method ?? arg)).toEqual([
    'PUT',
    'PATCH',
    'playlist',
  ]);
});

it.each([undefined, '5.7.7', '5.8.5', '5.9.0'])(
  'uses the original remote event format on %s',
  async version => {
    disconnect();
    connection.remote = true;
    connection.version = version;
    disconnect = connectPlayerEvents(dispatch);
    socket.onopen?.(new Event('open'));
    expect(socket.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ sourceId: 1 }));
    await open();
    transport.mockResolvedValueOnce({ data: [list(2)] });
    notify();
    await tick();
    expect(selected()).toBe(2);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][0]).toBe('playlist');
  },
);

it('refreshes the saved list once for an event during an item removal', async () => {
  await open();
  const patch = Promise.withResolvers<unknown>();
  const modified = { ...list(1), items: list(1).items.slice(1) };
  transport.mockReturnValueOnce(patch.promise).mockResolvedValueOnce({ data: [modified, list(2)] });
  void store.dispatch(playlistApi.endpoints.removeMedia.initiate({ id: 1, itemId: 'a' }));
  notify();
  notify();
  expect(read()?.entities[1]).toEqual(modified);
  expect(transport).toHaveBeenCalledTimes(1);
  patch.resolve({ data: modified });
  await tick();
  expect(read()?.ids).toEqual([1, 2]);
  expect(transport).toHaveBeenCalledTimes(2);
});

it.each([undefined, 'r1'])(
  'flushes a reordered draft before removing a row on revision %s',
  async revision => {
    const initial = { ...list(1), ...(revision && { revision }) };
    await open([initial]);
    const reordered = { ...initial, items: initial.items.toReversed() };
    const removed = { ...initial, items: initial.items.slice(1) };
    dispatch(moveItem(1, 0, 1));
    dispatch(updatePlaylist(1, previous => previous));
    transport.mockResolvedValueOnce({ data: reordered }).mockResolvedValueOnce({ data: removed });
    await store
      .dispatch(playlistApi.endpoints.removeMedia.initiate({ id: 1, itemId: 'a' }))
      .unwrap();
    await tick(1000);
    expect(transport.mock.calls.map(([arg]) => arg)).toEqual([
      { url: 'playlist', method: 'PUT', body: reordered },
      { url: 'playlist/1', method: 'PATCH', body: { remove: 'a' } },
    ]);
    if (!revision) expect(transport.mock.calls[0][0].body).not.toHaveProperty('revision');
    expect(read()?.entities[1]).toEqual(removed);
  },
);

it('sends an explicit clear before an immediate insertion', async () => {
  const initial = { ...list(1), revision: 'r1' };
  const empty = { ...initial, items: [] };
  const inserted = { ...initial, items: [{ id: 'c', md5: 'three' }], revision: 'r3' };
  await open([initial]);
  dispatch(updatePlaylist(1, empty));
  transport
    .mockResolvedValueOnce({ data: { ...empty, revision: 'r2' } })
    .mockResolvedValueOnce({ data: inserted });
  await store
    .dispatch(playlistApi.endpoints.insertMedia.initiate({ id: 1, insert: ['three'] }))
    .unwrap();
  await tick(1000);
  expect(transport.mock.calls.map(([arg]) => arg.body)).toEqual([empty, { insert: ['three'] }]);
  expect(read()?.entities[1]).toEqual(inserted);
});

it('preserves new rows and the new revision when a reorder starts during an insertion', async () => {
  const initial = { ...list(1), revision: 'r1' };
  const extra = { id: 'c', md5: 'three' };
  const inserted = { ...initial, items: [...initial.items, extra], revision: 'r2' };
  const reordered = { ...inserted, items: [...initial.items.toReversed(), extra] };
  await open([initial]);
  const patch = Promise.withResolvers<unknown>();
  transport
    .mockReturnValueOnce(patch.promise)
    .mockResolvedValueOnce({ data: { ...reordered, revision: 'r3' } });
  void store.dispatch(playlistApi.endpoints.insertMedia.initiate({ id: 1, insert: ['three'] }));
  dispatch(moveItem(1, 0, 1));
  dispatch(updatePlaylist(1, previous => previous));
  await tick(200);
  expect(transport).toHaveBeenCalledTimes(1);
  patch.resolve({ data: inserted });
  await tick();
  expect(transport.mock.calls[1][0].body).toEqual(reordered);
  expect(read()?.entities[1].revision).toBe('r3');
});

it('continues a newer draft on the revision returned by the first write', async () => {
  const initial = { ...list(1), revision: 'r1' };
  await open([initial]);
  const first = Promise.withResolvers<unknown>();
  const second = { ...initial, revision: 'r2', name: 'second' };
  transport
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ data: { ...second, revision: 'r3' } });
  dispatch(updatePlaylist(1, previous => ({ ...previous, name: 'first' })));
  await tick(200);
  dispatch(updatePlaylist(1, previous => ({ ...previous, name: 'second' })));
  await tick(200);
  expect(transport).toHaveBeenCalledTimes(1);
  first.resolve({ data: { ...initial, name: 'first', revision: 'r2' } });
  await tick();
  expect(transport.mock.calls[1][0].body).toEqual(second);
  expect(read()?.entities[1].revision).toBe('r3');
});

it('reloads a conflicted draft once and never retries a stale clear', async () => {
  const initial = { ...list(1), revision: 'r1' };
  const changed = { ...initial, name: 'other', revision: 'r2' };
  await open([initial]);
  transport
    .mockResolvedValueOnce({ error: { status: 409, data: 'internal\nmessage' } })
    .mockResolvedValueOnce({ data: [changed] });
  dispatch(updatePlaylist(1, previous => ({ ...previous, items: [] })));
  await tick(1000);
  expect(transport.mock.calls.map(([arg]) => arg.method ?? arg)).toEqual(['PUT', 'playlist']);
  expect(read()?.entities[1]).toEqual(changed);
  expect(snackbar).toHaveBeenCalledExactlyOnceWith(
    'Плейлист уже изменён. Повторите правку.',
    expect.objectContaining({ variant: 'error' }),
  );
});

it('shows a short copy error without adding a partial playlist', async () => {
  await open();
  transport.mockResolvedValueOnce({ error: { status: 500, data: 'sqlite\ninternal' } });
  await store.dispatch(playlistApi.endpoints.createPlaylist.initiate({ name: 'copy', flags: 0 }));
  expect(snackbar).toHaveBeenCalledExactlyOnceWith(
    'Не удалось создать плейлист',
    expect.objectContaining({ variant: 'error' }),
  );
  expect(read()?.ids).toEqual([1]);
});

it('restores a removed row if both the patch and refresh fail offline', async () => {
  await open();
  transport.mockResolvedValue({ error: { status: 'FETCH_ERROR', error: 'offline' } });
  await store.dispatch(playlistApi.endpoints.removeMedia.initiate({ id: 1, itemId: 'a' }));
  await tick();
  expect(read()?.entities[1]).toEqual(list(1));
  expect(transport).toHaveBeenCalledTimes(2);
  expect(snackbar).toHaveBeenCalledExactlyOnceWith(
    'Не удалось изменить плейлист',
    expect.objectContaining({ variant: 'error' }),
  );
});
