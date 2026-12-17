import { ipcRenderer } from 'electron';
import type { Dialog, SaveDialogSyncOptions } from 'electron';
import { readFileSync, statSync, writeFileSync } from 'fs';
import { basename, extname } from 'path';

import { setActivateDialogOpen, setRemoteDialogOpen } from '/@renderer/store/currentSlice';
import { setExternalMibs, updateExternalMibs } from '/@renderer/store/mibsSlice';
import type { ExternalMibInfo } from '/@common/externalMib';
import type { ClassicConfigurationFile } from '/@common/classicConfiguration';
import { MAX_CLASSIC_BASE64_LENGTH, MAX_CLASSIC_FILE_BYTES } from '/@common/classicConfiguration';

import ipcDispatch from '../common/ipcDispatch';

export const showOpenDialogSync: Dialog['showOpenDialogSync'] = (options): string[] | undefined =>
  ipcRenderer.sendSync('showOpenDialogSync', options) as string[] | undefined;

export const showErrorBox: Dialog['showErrorBox'] = (title, content): void => {
  ipcRenderer.sendSync('showErrorBox', title, content);
};

export const showSaveDialogSync = (options: SaveDialogSyncOptions): string | undefined =>
  (ipcRenderer.sendSync('showSaveDialogSync', options) as string | undefined) ?? undefined;

export function selectTaurusCardFile(): { ncpPath: string } | ClassicConfigurationFile | undefined {
  const [filename] =
    showOpenDialogSync({
      title: 'Выбрать RCFGX, NCP или OSCFG',
      filters: [{ name: 'Конфигурация приёмных карт', extensions: ['rcfgx', 'ncp', 'oscfg'] }],
      properties: ['openFile'],
    }) ?? [];
  if (!filename) return undefined;
  try {
    const extension = extname(filename).toLowerCase();
    if (extension === '.ncp') return { ncpPath: filename };
    if (extension !== '.rcfgx' && extension !== '.oscfg')
      throw new Error('Выберите файл RCFGX, NCP или OSCFG');
    const stat = statSync(filename);
    if (!stat.isFile() || !stat.size || stat.size > MAX_CLASSIC_FILE_BYTES)
      throw new Error('Недопустимый размер файла конфигурации');
    const bytes = readFileSync(filename);
    if (!bytes.length || bytes.length > MAX_CLASSIC_FILE_BYTES)
      throw new Error('Недопустимый размер файла конфигурации');
    return { filename: basename(filename), content: bytes.toString('base64') };
  } catch (error) {
    showErrorBox('Ошибка загрузки', error instanceof Error ? error.message : String(error));
    return undefined;
  }
}

export function saveClassicConfiguration(content: string, extension: 'scr' | 'oscfg'): boolean {
  if (
    (extension !== 'scr' && extension !== 'oscfg') ||
    typeof content !== 'string' ||
    !content ||
    content.length > MAX_CLASSIC_BASE64_LENGTH
  )
    throw new Error('Недопустимый файл конфигурации');
  const bytes = Buffer.from(content, 'base64');
  if (bytes.length > MAX_CLASSIC_FILE_BYTES || bytes.toString('base64') !== content)
    throw new Error('Некорректные данные конфигурации');
  const path = showSaveDialogSync({
    title: 'Сохранить конфигурацию NovaStar',
    defaultPath: `NovaStar-${new Date().toISOString().slice(0, 10)}.${extension}`,
    filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
  });
  if (!path) return false;
  if (!path.toLowerCase().endsWith(`.${extension}`)) throw new Error(`Укажите файл .${extension}`);
  writeFileSync(path, bytes);
  return true;
}

type SaveOpts = Pick<SaveDialogSyncOptions, 'title' | 'defaultPath'> & {
  data: Record<string, unknown>;
};

export const saveJSON = (options: SaveOpts): boolean => {
  const { title = 'Сохранить как', defaultPath, data } = options;
  const fileName: string | undefined = showSaveDialogSync({
    title,
    defaultPath,
    filters: [
      {
        name: 'JSON',
        extensions: ['json'],
      },
    ],
  });
  if (fileName) {
    writeFileSync(fileName, JSON.stringify(data, null, 2));
    return true;
  }
  return false;
};

export const loadJSON = (title = 'Загрузить из'): Record<string, unknown> | null => {
  const [fileName] =
    showOpenDialogSync({
      title,
      filters: [
        {
          name: 'JSON',
          extensions: ['json'],
        },
      ],
      properties: ['openFile'],
    }) ?? [];
  if (fileName) {
    try {
      return JSON.parse(readFileSync(fileName).toString()) as Record<string, unknown>;
    } catch {
      showErrorBox('Ошибка загрузки', 'Файл испорчен');
    }
  }
  return null;
};

export const openExternalMib = (): void => ipcRenderer.send('openExternalMib');
export const removeExternalMib = (name: string): void =>
  ipcRenderer.send('removeExternalMib', name);

ipcRenderer.on('manageExternalMibs', (_, items: ExternalMibInfo[]) =>
  ipcDispatch(setExternalMibs(items)),
);
ipcRenderer.on('externalMibsChanged', (_, items: ExternalMibInfo[]) =>
  ipcDispatch(updateExternalMibs(items)),
);
ipcRenderer.on('editRemoteHosts', () => ipcDispatch(setRemoteDialogOpen(true)));
ipcRenderer.on('activateLicense', () => ipcDispatch(setActivateDialogOpen(true)));
