import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { createReadStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { MediaDownloadProgress } from '/@common/mediaDownload';
import { copyRemoteMedia } from './remoteMediaDownload';

import { isGmib, isPlayer } from '/@common/WindowParams';
import { supportsFeature } from '/@common/capabilities';
import { findParamsByWebContentsId } from './windowStore';

const validateFilename: (filename: unknown) => asserts filename is string = filename => {
  if (
    typeof filename !== 'string' ||
    !filename ||
    filename === '.' ||
    filename === '..' ||
    /[\\/\0]/.test(filename) ||
    path.basename(filename) !== filename
  ) {
    throw new Error('Некорректное имя файла');
  }
};

const assertNotSource = async (source: string, destination: string): Promise<void> => {
  const sourceReal = await fs.realpath(source);
  if (path.resolve(source) === path.resolve(destination))
    throw new Error('Нельзя сохранить файл поверх оригинала');
  try {
    if ((await fs.realpath(destination)) === sourceReal)
      throw new Error('Нельзя сохранить файл поверх оригинала');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
};

const downloads = new WeakMap<Electron.WebContents, Map<string, AbortController>>();
const userCancelled = new Error('Скачивание отменено');

export const downloadMedia = async (
  filename: string,
  sender: Electron.WebContents,
  params: { host: string; nibusPort: number; info?: { version?: string } },
  requestId: string = randomUUID(),
): Promise<boolean> => {
  validateFilename(filename);
  const remote = params.host !== 'localhost';
  if (!supportsFeature('mediaFileDownload', params.info?.version, remote)) {
    throw new Error('Загрузка файлов недоступна на этой версии удаленного GMIB');
  }
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(requestId))
    throw new Error('Некорректный идентификатор скачивания');
  const active = downloads.get(sender) ?? new Map<string, AbortController>();
  if (active.has(requestId)) throw new Error('Скачивание уже выполняется');
  const controller = new AbortController();
  const { signal } = controller;
  active.set(requestId, controller);
  downloads.set(sender, active);
  const onDestroyed = () => controller.abort(new Error('Окно закрыто'));
  sender.once('destroyed', onDestroyed);
  let lastUpdate = 0;
  let retrying = false;
  const report = (progress: MediaDownloadProgress) => {
    const now = Date.now();
    if (
      !progress.retry &&
      !retrying &&
      progress.received &&
      progress.received !== progress.total &&
      now - lastUpdate < 250
    )
      return;
    if (!signal.aborted && !sender.isDestroyed()) {
      sender.send('mediaDownloadProgress', requestId, progress);
      lastUpdate = now;
      retrying = Boolean(progress.retry);
    }
  };

  let temporary: string | undefined;
  try {
    const parent = BrowserWindow.fromWebContents(sender) ?? undefined;
    const options: Electron.SaveDialogOptions = {
      defaultPath: path.join(app.getPath('downloads'), filename),
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    };
    const { canceled, filePath } = parent
      ? await dialog.showSaveDialog(parent, options)
      : await dialog.showSaveDialog(options);
    if (canceled || !filePath) return false;
    if (sender.isDestroyed()) throw new Error('Окно закрыто');

    signal.throwIfAborted();
    const tempPath = path.join(path.dirname(filePath), '.gmib-' + randomUUID() + '.download');
    const output = await fs.open(tempPath, 'wx', 0o600);
    temporary = tempPath;
    try {
      if (remote) {
        const url = `http://${params.host}:${params.nibusPort + 1}/public/${encodeURIComponent(filename)}`;
        await copyRemoteMedia(sender.session, url, output, signal, report);
      } else {
        const source = path.join(app.getPath('userData'), 'media', filename);
        const sourceStat = await fs.lstat(source);
        if (!sourceStat.isFile() || sourceStat.isSymbolicLink())
          throw new Error('Локальный медиафайл не найден');
        await assertNotSource(source, filePath);
        let received = 0;
        for await (const chunk of createReadStream(source, { signal })) {
          if (!Buffer.isBuffer(chunk)) throw new Error('Некорректные данные медиафайла');
          await output.writeFile(chunk);
          received += chunk.length;
          report({ received, total: sourceStat.size });
        }
      }
    } finally {
      await output.close();
    }
    signal.throwIfAborted();
    if (sender.isDestroyed()) throw new Error('Окно закрыто');
    await fs.rename(tempPath, filePath);
    temporary = undefined;
    return true;
  } catch (error) {
    if (signal.reason === userCancelled) return false;
    signal.throwIfAborted();
    throw error;
  } finally {
    active.delete(requestId);
    sender.removeListener('destroyed', onDestroyed);
    if (temporary) await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
};

void app.whenReady().then(() => {
  ipcMain.on('cancelMediaDownload', (event, requestId: string) => {
    downloads.get(event.sender)?.get(requestId)?.abort(userCancelled);
  });
  ipcMain.handle('downloadMedia', async (event, filename: string, requestId?: string) => {
    const params = findParamsByWebContentsId(event.sender.id);
    const owner = isGmib(params) ? params : isPlayer(params) ? params.parent : undefined;
    if (!owner) throw new Error('Загрузка доступна только из окна GMIB или плеера');
    return downloadMedia(filename, event.sender, owner, requestId);
  });
});
