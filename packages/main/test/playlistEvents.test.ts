import { EventEmitter, once } from 'node:events';
import fs from 'node:fs/promises';

import express from 'express';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

// Exercise the real HTTP routes, SQLite database and WebSocket delivery filter.
// Keep Electron and the unrelated services mounted by api.ts out of the test.
const root = await vi.hoisted(async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return mkdtemp(join(tmpdir(), 'gmib-playlist-events-'));
});
vi.mock('electron', () => ({ app: { getPath: () => root, on: vi.fn(), quit: vi.fn() } }));
vi.mock('electron-log', () => ({
  default: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), log: vi.fn(), warn: vi.fn() },
}));
vi.mock('../src/config', () => ({ port: { host: '127.0.0.1', port: 0 } }));
vi.mock('../src/localConfig', () => ({ default: { get: vi.fn() } }));
vi.mock('../src/auth', () => ({ default: vi.fn() }));
vi.mock('../src/apiAuth', () => ({ mountApiAuth: vi.fn() }));
vi.mock('../src/managementApi', () => ({ mountManagementSettingsApi: vi.fn() }));
vi.mock('../src/managementHostsApi', () => ({ mountManagementHostsApi: vi.fn() }));
vi.mock('../src/playerConfigurationApi', () => ({ mountPlayerConfigurationApi: vi.fn() }));
vi.mock('../src/charonApi', () => ({ mountCharonApi: vi.fn() }));
vi.mock('../src/MasterBrowser', () => ({ default: {} }));
vi.mock('../src/pluginManagementRouter', () => ({ pluginManagementRouter: vi.fn() }));
vi.mock('../src/pluginApiMount', () => ({
  mountAuthenticatedPluginApi: vi.fn(),
  mountRemotePluginControlGateway: vi.fn(),
}));
vi.mock('../src/mediaUpload', () => ({ createMediaUploadHandler: () => vi.fn() }));
vi.mock('../src/playbackStatisticsApi', () => ({ mountPlaybackStatisticsApi: vi.fn() }));
vi.mock('../src/playbackStatisticsDatabase', () => ({ getPlaybackStatisticsStore: vi.fn() }));
vi.mock('../src/srpAuthRuntime', () => ({ srpAuthRouter: vi.fn() }));
vi.mock('../src/windowStore', () => ({ findPlayerWindow: vi.fn() }));
vi.mock('../src/finitePlaybackRegistry', () => ({}));
vi.mock('../src/playbackOutputState', () => ({}));
vi.mock('../src/getAllDisplays', () => ({}));
vi.mock('../src/gmibScheduler', () => ({}));
vi.mock('../src/history', () => ({}));
vi.mock('../src/kioskMode', () => ({}));
vi.mock('../src/operatingSystem', () => ({}));
vi.mock('../src/licenseState', () => ({ hasLicenseCapability: vi.fn(() => true) }));
vi.mock('../src/licenseSessionAssertion', () => ({}));
vi.mock('../src/manualLicenseActivation', () => ({}));
vi.mock('../src/machineId', () => ({}));
vi.mock('../src/mainMenu', () => ({}));
vi.mock('../src/playerScheduler', () => ({}));
vi.mock('../src/playerWindow', () => ({}));
vi.mock('../src/playbackEvents', () => ({}));
vi.mock('../src/openHandler', () => ({}));
vi.mock('../src/relaunch', () => ({}));
vi.mock('../src/secret', () => ({}));
vi.mock('../src/screenOutput', () => ({}));
vi.mock('../src/updater', () => ({}));

import api from '../src/api';
import { closeDatabase, dbReady, withStatementTransaction } from '../src/db';
import { insertMedia } from '../src/media';
import { getPlaylistItems, getPlaylists, insertPlaylist } from '../src/playlist';
import { getPlayer, insertPlayer, insertScreen, loadScreen, updateScreen } from '../src/screen';
import { hasLicenseCapability } from '../src/licenseState';
import server, { app, broadcast, wss } from '../src/server';

const connect = (remoteAddress: string, sourceId: number, readyState: number = WebSocket.OPEN) => {
  const events: unknown[] = [];
  const socket = Object.assign(new EventEmitter(), {
    _socket: { remoteAddress },
    readyState,
    send: (text: string) => events.push(JSON.parse(text)),
  });
  wss.clients.add(socket as unknown as WebSocket);
  wss.emit('connection', socket, { headers: {} });
  socket.emit('message', Buffer.from(JSON.stringify({ sourceId })));
  return events;
};

const local = '127.0.0.1';
const sender = connect(local, 1);
const samePlayer = connect(local, 1);
const otherPlayer = connect(local, 2);
const remote = connect('192.0.2.1', 1);
const closed = connect(local, 2, WebSocket.CLOSED);
const recipients = [sender, samePlayer, otherPlayer, remote];
let url: string;
beforeAll(async () => {
  app.use('/api', express.json(), api);
  await dbReady;
  if (!server.listening) await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('test server did not start');
  url = `http://127.0.0.1:${address.port}/api/playlist`;
});

beforeEach(() => {
  for (const events of [...recipients, closed]) events.length = 0;
});

it('keeps USB brightness bindings through legacy edits and notifies all open screens', async () => {
  const { lastID: id } = await insertScreen({ name: 'USB', left: 0, top: 0 });
  const original = await loadScreen(id);
  const base = url.replace(/playlist$/, 'screen');
  const put = (paths: unknown, screenId = id) =>
    fetch(`${base}/${screenId}/usb`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paths }),
    });
  const paths = ['/USB@2-1', '/COM4', '/dev/ttyUSB0'];
  vi.mocked(hasLicenseCapability).mockReturnValueOnce(false);
  expect((await put(paths)).status).toBe(403);
  expect((await put(paths, id + 10)).status).toBe(404);
  expect((await put(paths)).status).toBe(200);
  for (const events of recipients) expect(events).toContainEqual({ event: 'screen', data: [0] });
  await updateScreen({ ...original!, name: 'Renamed' });
  for (const invalid of [
    undefined,
    {},
    ['192.0.2.1/COM4'],
    ['taurus:*'],
    [null],
    ['/COM4', '/COM4'],
  ]) {
    expect((await put(invalid)).status).toBe(400);
  }
  expect(await (await fetch(base)).json()).toContainEqual(
    expect.objectContaining({ id, usbControllers: paths, name: 'Renamed' }),
  );
  expect((await put([])).ok).toBe(true);
  expect(await loadScreen(id)).toMatchObject({ usbControllers: [] });
  expect((await put(null)).ok).toBe(true);
  expect(await loadScreen(id)).not.toHaveProperty('usbControllers');
});

afterAll(async () => {
  wss.clients.clear();
  wss.close();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await closeDatabase();
  await fs.rm(root, { recursive: true, force: true });
});

const write = (method: string, id?: number, body?: unknown) =>
  fetch(id === undefined ? url : `${url}/${id}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-ni-source-id': '1' },
    body: JSON.stringify(body),
  });

const expectDelivered = (...events: string[]) => {
  for (const received of recipients)
    expect(received).toEqual(events.map(event => ({ event, data: [0] })));
  expect(closed).toEqual([]);
};

it('notifies every open connection when creating a playlist', async () => {
  const result = await write('POST', undefined, { name: 'new', flags: 0 });
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ name: 'new' });
  expectDelivered('playlist');
});

it('also notifies clients sharing an address with a caller without a player ID', async () => {
  const result = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'external', flags: 0 }),
  });
  expect(result.status).toBe(200);
  expectDelivered('playlist');
});

it('notifies every open connection after a PUT', async () => {
  const { lastID: id } = await insertPlaylist({ name: 'old', flags: 0 });
  const result = await write('PUT', undefined, { id, name: 'renamed', flags: 0, items: [] });
  expect(result.status).toBe(200);
  expectDelivered('playlist');
});

it('notifies every open connection after inserting and removing media', async () => {
  const { lastID: id } = await insertPlaylist({ name: 'items', flags: 0 });
  const original = { md5: 'abc', filename: 'test.mp4' };
  await insertMedia({
    ...original,
    original,
    duration: 10,
    size: 12,
    streams: 1,
    width: 64,
    height: 64,
  });
  expect((await write('PATCH', id, { insert: [original.md5] })).status).toBe(200);
  expectDelivered('playlist');
  const [item] = await getPlaylistItems(id);
  expect((await write('PATCH', id, { remove: item.id })).status).toBe(200);
  expectDelivered('playlist', 'playlist');
});

const addMedia = (md5: string) => {
  const original = { md5, filename: `${md5}.mp4` };
  return insertMedia({
    ...original,
    original,
    duration: 10,
    size: 12,
    streams: 1,
    width: 64,
    height: 64,
  });
};

it('rolls back the header and first row if a later item is no longer available', async () => {
  await addMedia('copy');
  const before = await getPlaylists();
  const body = { name: 'copy', flags: 0, items: [{ md5: 'copy' }, { md5: 'missing' }] };
  const failed = await write('POST', undefined, body);
  expect(failed.status).toBe(500);
  expect(await failed.json()).toEqual({ message: 'Не удалось создать плейлист' });
  expect(await getPlaylists()).toEqual(before);
  expectDelivered();

  const saved = await write('POST', undefined, {
    ...body,
    items: [{ md5: 'copy' }, { md5: 'copy' }],
  });
  expect(saved.status).toBe(200);
  const playlist = await saved.json();
  expect(playlist.name).toBe('copy');
  expect(playlist.items).toHaveLength(2);
  expect(playlist.items[0].id).not.toBe(playlist.items[1].id);
  expectDelivered('playlist');
});

it('does not expose in-progress statements to readers outside the transaction', async () => {
  const inserted = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const transaction = withStatementTransaction('IMMEDIATE', async () => {
    await insertPlaylist({ name: 'uncommitted', flags: 0 });
    inserted.resolve();
    await resume.promise;
    throw new Error('rollback');
  });
  await inserted.promise;
  try {
    expect((await getPlaylists()).some(row => row.name === 'uncommitted')).toBe(false);
  } finally {
    resume.resolve();
    await expect(transaction).rejects.toThrow('rollback');
  }
  expect((await getPlaylists()).some(row => row.name === 'uncommitted')).toBe(false);
});

it('reserves distinct names within the write lock even during concurrent copies', async () => {
  const responses = await Promise.all(
    Array.from({ length: 6 }, () => write('POST', undefined, { name: 'parallel', flags: 0 })),
  );
  const names = await Promise.all(responses.map(async response => (await response.json()).name));
  expect(names.sort()).toEqual([
    'parallel',
    'parallel-1',
    'parallel-2',
    'parallel-3',
    'parallel-4',
    'parallel-5',
  ]);
});

it('does not block subsequent writes on an oversized numeric name suffix', async () => {
  const name = 'list-9007199254740992';
  await insertPlaylist({ name, flags: 0 });
  const result = await write('POST', undefined, { name, flags: 0 });
  expect(await result.json()).toMatchObject({ name: `${name}-1` });
});

it('rolls back failed PUT and PATCH and limits row deletion to its own playlist', async () => {
  await addMedia('kept');
  const { lastID: id } = await insertPlaylist({ name: 'target', flags: 0 });
  const { lastID: other } = await insertPlaylist({ name: 'other', flags: 0 });
  const saved = await (await write('PATCH', id, { insert: ['kept'] })).json();
  const [item] = saved.items;
  expect((await write('PATCH', id, { insert: ['kept', 'missing'] })).status).toBe(500);
  expect(
    (
      await write('PUT', undefined, {
        ...saved,
        name: 'bad',
        items: [item, { id: 'invalid', md5: 'missing' }],
      })
    ).status,
  ).toBe(500);
  expectDelivered('playlist');
  expect((await write('PATCH', other, { remove: item.id })).status).toBe(200);
  expect(await (await fetch(`${url}/${id}`)).json()).toEqual(saved);
});

it('only announces the playlist when no player was assigned', async () => {
  const { lastID: id } = await insertPlaylist({ name: 'unassigned', flags: 0 });
  expect((await write('DELETE', id)).status).toBe(204);
  expectDelivered('playlist');
});

it('refreshes player assignments as well when deleting an assigned playlist', async () => {
  const { lastID: id } = await insertPlaylist({ name: 'assigned', flags: 0 });
  const player = await insertPlayer({ name: 'player', playlistId: id, current: 'item' });
  expect((await write('DELETE', id)).status).toBe(204);
  const updated = await getPlayer(player.lastID);
  expect(updated).toBeDefined();
  expect(updated?.playlistId).toBeUndefined();
  expect(updated?.current).toBeUndefined();
  expectDelivered('playlist', 'player');
});

it('does not announce a missing playlist', async () => {
  expect((await write('DELETE', 9999)).status).toBe(404);
  expectDelivered();
});

it('keeps sender filtering for ordinary player events', () => {
  broadcast({ event: 'player', remote: local, sourceId: 1 });
  expect(sender).toEqual([]);
  expect(samePlayer).toEqual([]);
  expect(otherPlayer).toEqual([{ event: 'player', data: [0] }]);
  expect(remote).toEqual(otherPlayer);
  expect(closed).toEqual([]);
});

it('rejects a stale replacement and clear after a PATCH without broadcasting them', async () => {
  await addMedia('order');
  const initial = await (
    await write('POST', undefined, {
      name: 'order',
      flags: 0,
      items: [{ md5: 'order' }, { md5: 'order' }],
    })
  ).json();
  expect(initial.revision).toBeTruthy();
  expect(await (await fetch(url)).json()).toContainEqual(initial);
  const updated = await (await write('PATCH', initial.id, { remove: initial.items[0].id })).json();
  expect(updated.revision).not.toBe(initial.revision);
  for (const items of [initial.items.reverse(), []]) {
    const conflict = await write('PUT', undefined, { ...initial, items });
    expect(conflict.status).toBe(409);
  }
  expectDelivered('playlist', 'playlist');
  expect(await (await fetch(`${url}/${initial.id}`)).json()).toEqual(updated);

  const clear = await write('PUT', undefined, { ...updated, items: [] });
  expect(clear.status).toBe(200);
  expect(await clear.json()).toMatchObject({ items: [] });
});

it('allows only one parallel editor to save from the same revision', async () => {
  const snapshot = await (await write('POST', undefined, { name: 'race', flags: 0 })).json();
  const results = await Promise.all(
    ['left', 'right'].map(name => write('PUT', undefined, { ...snapshot, name })),
  );
  expect(results.map(response => response.status).sort()).toEqual([200, 409]);
  expectDelivered('playlist', 'playlist');
  const saved = await results.find(response => response.ok)!.json();
  expect(saved.revision).not.toBe(snapshot.revision);
  expect(await (await fetch(`${url}/${snapshot.id}`)).json()).toEqual(saved);
});

it('still supports full replacements for management clients with and without a revision', async () => {
  await addMedia('replacement');
  const { lastID: id } = await insertPlaylist({ name: 'replacement', flags: 0 });
  const body = { id, name: 'replacement', flags: 0, items: [{ id: 'legacy', md5: 'replacement' }] };
  const saved = await (await write('PUT', undefined, body)).json();
  expect(saved).toMatchObject(body);
  const items = [{ id: 'new-id', md5: 'replacement', duration: 1 }];
  const replacement = await write('PUT', undefined, { ...saved, items });
  expect(await replacement.json()).toMatchObject({ items });
});
