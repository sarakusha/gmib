import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  downloads: '',
  userData: '',
  saveDialog: vi.fn(),
  fetch: vi.fn(),
  handlers: new Map<string, (event: { sender: unknown }, id: string) => void>(),
  send: vi.fn(),
  feature: vi.fn(() => true),
}));
vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }));
vi.mock('electron', () => ({
  app: {
    whenReady: () => Promise.resolve(),
    getPath: (key: string) => (key === 'downloads' ? mocks.downloads : mocks.userData),
  },
  BrowserWindow: { fromWebContents: () => undefined },
  dialog: { showSaveDialog: mocks.saveDialog },
  ipcMain: { handle: vi.fn(), on: mocks.handlers.set.bind(mocks.handlers) },
}));
vi.mock('/@common/capabilities', () => ({ supportsFeature: mocks.feature }));
vi.mock('../src/windowStore', () => ({ findParamsByWebContentsId: vi.fn() }));

import { downloadMedia } from '../src/mediaDownload';

let root: string;
let sender: EventEmitter & { session: { fetch: typeof mocks.fetch }; isDestroyed: () => boolean };
const local = { host: 'localhost', nibusPort: 9010 };
const remote = { host: '192.0.2.4', nibusPort: 9010, info: { version: '3.6.5' } };

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'gmib-media-download-'));
  mocks.downloads = root;
  mocks.userData = path.join(root, 'userdata');
  await import('node:fs/promises').then(fs =>
    fs.mkdir(path.join(mocks.userData, 'media'), { recursive: true }),
  );
  mocks.saveDialog.mockReset();
  mocks.fetch.mockReset();
  mocks.send.mockReset();
  mocks.feature.mockReset().mockReturnValue(true);
  sender = Object.assign(new EventEmitter(), {
    session: { fetch: mocks.fetch },
    send: mocks.send,
    isDestroyed: () => false,
  });
});
afterEach(async () => rm(root, { recursive: true, force: true }));

describe('downloadMedia', () => {
  it('copies a local media file into the selected destination', async () => {
    const source = path.join(mocks.userData, 'media', 'clip.mp4');
    const destination = path.join(root, 'saved.mp4');
    await writeFile(source, 'local bytes');
    mocks.saveDialog.mockResolvedValue({ canceled: false, filePath: destination });
    await expect(downloadMedia('clip.mp4', sender as never, local)).resolves.toBe(true);
    await expect(readFile(destination, 'utf8')).resolves.toBe('local bytes');
  });

  it('fetches remote bytes from the selected host and port', async () => {
    const destination = path.join(root, 'remote.mp4');
    mocks.saveDialog.mockResolvedValue({ canceled: false, filePath: destination });
    mocks.fetch.mockResolvedValue(new Response('remote bytes'));
    await expect(downloadMedia('clip.mp4', sender as never, remote)).resolves.toBe(true);
    expect(mocks.fetch).toHaveBeenCalledWith(
      'http://192.0.2.4:9011/public/clip.mp4',
      expect.objectContaining({ redirect: 'manual', signal: expect.any(AbortSignal) }),
    );
    await expect(readFile(destination, 'utf8')).resolves.toBe('remote bytes');
  });

  it('URL-encodes special characters in a remote filename', async () => {
    mocks.saveDialog.mockResolvedValue({
      canceled: false,
      filePath: path.join(root, 'special.mp4'),
    });
    mocks.fetch.mockResolvedValue(new Response('bytes'));
    await expect(downloadMedia('résumé #1.mp4', sender as never, remote)).resolves.toBe(true);
    expect(mocks.fetch).toHaveBeenCalledWith(
      'http://192.0.2.4:9011/public/r%C3%A9sum%C3%A9%20%231.mp4',
      expect.any(Object),
    );
  });

  it('returns false when the save dialog is canceled', async () => {
    mocks.saveDialog.mockResolvedValue({ canceled: true });
    await expect(downloadMedia('clip.mp4', sender as never, local)).resolves.toBe(false);
  });

  it('preserves an existing destination when the remote request fails', async () => {
    const destination = path.join(root, 'keep.mp4');
    await writeFile(destination, 'old file');
    mocks.saveDialog.mockResolvedValue({ canceled: false, filePath: destination });
    mocks.fetch.mockResolvedValue(new Response(null, { status: 404 }));
    await expect(downloadMedia('clip.mp4', sender as never, remote)).rejects.toThrow(/не найден/);
    await expect(readFile(destination, 'utf8')).resolves.toBe('old file');
  });

  it('preserves destination and removes the temporary file after a mid-stream failure', async () => {
    const destination = path.join(root, 'keep-after-stream-error.mp4');
    await writeFile(destination, 'old file');
    mocks.saveDialog.mockResolvedValue({ canceled: false, filePath: destination });
    let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        bodyController = controller;
        controller.enqueue(new TextEncoder().encode('partial new bytes'));
      },
    });
    mocks.fetch.mockResolvedValue(new Response(body));
    const pending = downloadMedia('clip.mp4', sender as never, remote);
    await vi.waitFor(async () => {
      expect((await readdir(root)).some(name => name.endsWith('.download'))).toBe(true);
    });
    bodyController?.error(new Error('connection interrupted'));
    await expect(pending).rejects.toThrow('Соединение прервано');
    await expect(readFile(destination, 'utf8')).resolves.toBe('old file');
    await expect(readdir(root)).resolves.toEqual(
      expect.not.arrayContaining([expect.stringMatching(/\.download$/)]),
    );
  });

  it('aborts and removes the temporary file if the sender closes during transfer', async () => {
    const destination = path.join(root, 'closed-window.mp4');
    mocks.saveDialog.mockResolvedValue({ canceled: false, filePath: destination });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('partial bytes'));
      },
    });
    mocks.fetch.mockResolvedValue(new Response(body));
    const pending = downloadMedia('clip.mp4', sender as never, remote);
    await vi.waitFor(async () => {
      expect((await readdir(root)).some(name => name.endsWith('.download'))).toBe(true);
    });
    sender.emit('destroyed');
    await expect(pending).rejects.toThrow();
    await expect(readdir(root)).resolves.toEqual(
      expect.not.arrayContaining([expect.stringMatching(/\.download$/)]),
    );
    await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not allow saving a local media file over its source', async () => {
    const source = path.join(mocks.userData, 'media', 'clip.mp4');
    await writeFile(source, 'original bytes');
    mocks.saveDialog.mockResolvedValue({ canceled: false, filePath: source });
    await expect(downloadMedia('clip.mp4', sender as never, local)).rejects.toThrow(/оригинал/);
    await expect(readFile(source, 'utf8')).resolves.toBe('original bytes');
  });

  it.each(['../clip.mp4', 'folder\\clip.mp4', '.', '..', 'a\0b'])(
    'rejects unsafe filename %s',
    async filename => {
      await expect(downloadMedia(filename, sender as never, local)).rejects.toThrow();
      expect(mocks.saveDialog).not.toHaveBeenCalled();
    },
  );

  it('rejects unsupported remote versions before opening the dialog', async () => {
    mocks.feature.mockReturnValue(false);
    await expect(
      downloadMedia('clip.mp4', sender as never, { ...remote, info: { version: '3.6.4' } }),
    ).rejects.toThrow(/версии/);
    expect(mocks.saveDialog).not.toHaveBeenCalled();
  });
});

describe('slow remote downloads', () => {
  const etag = 'W/"6-1a1e36034c2"';
  const date = 'Mon, 16 Nov 2026 08:01:35 GMT';
  const headers = { 'Content-Length': '6', ETag: etag, 'Last-Modified': date };
  const partial = () => new Response('abc', { headers });
  const remaining = (extra = {}) =>
    new Response('def', {
      status: 206,
      headers: { ...headers, 'Content-Range': 'bytes 3-5/6', 'Content-Length': '3', ...extra },
    });
  const request = () => downloadMedia('video.mkv', sender as never, remote, 'video_1');
  const cancel = (owner: unknown) =>
    mocks.handlers.get('cancelMediaDownload')!({ sender: owner }, 'video_1');
  let file: string;
  beforeEach(() => {
    file = path.join(root, 'saved.mkv');
    mocks.saveDialog.mockResolvedValue({ canceled: false, filePath: file });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resumes at the written offset using Last-Modified for an Express weak ETag', async () => {
    mocks.fetch.mockResolvedValueOnce(partial()).mockResolvedValueOnce(remaining());
    await expect(request()).resolves.toBe(true);
    expect(mocks.fetch.mock.calls[1][1].headers).toEqual({ Range: 'bytes=3-', 'If-Range': date });
    expect(mocks.send).toHaveBeenCalledWith('mediaDownloadProgress', 'video_1', {
      received: 3,
      total: 6,
      retry: 1,
    });
    expect(mocks.send).toHaveBeenLastCalledWith('mediaDownloadProgress', 'video_1', {
      received: 6,
      total: 6,
    });
    expect(await readFile(file, 'utf8')).toBe('abcdef');
    expect(await readdir(root)).not.toContainEqual(expect.stringMatching(/\.download$/));
    expect(sender.listenerCount('destroyed')).toBe(0);
  });

  it('restarts from zero when the host ignores Range', async () => {
    mocks.fetch
      .mockResolvedValueOnce(partial())
      .mockResolvedValueOnce(new Response('xy', { headers: { 'Content-Length': '2' } }));
    await expect(request()).resolves.toBe(true);
    expect(await readFile(file, 'utf8')).toBe('xy');
  });

  it.each([
    [{ ETag: 'W/"changed"' }, 'изменился'],
    [{ 'Content-Range': 'bytes 2-4/6' }, 'диапазон'],
    [{ 'Content-Range': 'bytes 3-5/7' }, 'диапазон'],
    [{ 'Content-Length': '5' }, 'диапазон'],
  ])('does not append an inconsistent partial response %j', async (extra, message) => {
    await writeFile(file, 'old');
    mocks.fetch.mockResolvedValueOnce(partial()).mockResolvedValueOnce(remaining(extra));
    await expect(request()).rejects.toThrow(message);
    expect(await readFile(file, 'utf8')).toBe('old');
    expect(await readdir(root)).not.toContainEqual(expect.stringMatching(/\.download$/));
  });

  it('keeps waiting after 30 seconds, then recovers from two minutes of inactivity', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('abc'));
      },
    });
    mocks.fetch
      .mockResolvedValueOnce(new Response(body, { headers }))
      .mockResolvedValueOnce(remaining());
    const pending = request();
    await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(35_000);
    expect(mocks.fetch.mock.calls[0][1].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mocks.fetch.mock.calls[0][1].signal.aborted).toBe(true);
    await expect(pending).resolves.toBe(true);
    expect(await readFile(file, 'utf8')).toBe('abcdef');
  });

  it('limits retries and reports an actionable error instead of AbortError', async () => {
    mocks.fetch.mockRejectedValue(new DOMException('The operation was aborted', 'AbortError'));
    await expect(request()).rejects.toThrow('Проверьте соединение');
    expect(mocks.fetch).toHaveBeenCalledTimes(5);
    expect(await readdir(root)).not.toContainEqual(expect.stringMatching(/\.download$/));
  });

  it('allows cancellation only by the owning window and cleans up the partial file', async () => {
    await writeFile(file, 'old');
    mocks.fetch.mockResolvedValue(new Response(new ReadableStream<Uint8Array>(), { headers }));
    const pending = request();
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalled());
    cancel({});
    expect(mocks.fetch.mock.calls[0][1].signal.aborted).toBe(false);
    cancel(sender);
    await expect(pending).resolves.toBe(false);
    expect(mocks.fetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(await readFile(file, 'utf8')).toBe('old');
    expect(await readdir(root)).not.toContainEqual(expect.stringMatching(/\.download$/));
    mocks.fetch.mockResolvedValueOnce(new Response('replacement'));
    await expect(request()).resolves.toBe(true);
    expect(await readFile(file, 'utf8')).toBe('replacement');
  });
});
