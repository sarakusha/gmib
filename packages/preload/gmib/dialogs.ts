import { ipcRenderer } from 'electron';
import type { Dialog, SaveDialogSyncOptions } from 'electron';
import { readFileSync, writeFileSync } from 'fs';

import { setActivateDialogOpen, setRemoteDialogOpen } from '/@renderer/store/currentSlice';
import { setExternalMibs, updateExternalMibs } from '/@renderer/store/mibsSlice';
import type { ExternalMibInfo } from '/@common/externalMib';

import ipcDispatch from '../common/ipcDispatch';

export const showOpenDialogSync: Dialog['showOpenDialogSync'] = (options): string[] | undefined =>
  ipcRenderer.sendSync('showOpenDialogSync', options) as string[] | undefined;

export const showErrorBox: Dialog['showErrorBox'] = (title, content): void => {
  ipcRenderer.sendSync('showErrorBox', title, content);
};

export const showSaveDialogSync = (options: SaveDialogSyncOptions): string | undefined =>
  (ipcRenderer.sendSync('showSaveDialogSync', options) as string | undefined) ?? undefined;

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
