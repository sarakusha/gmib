import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

import { getMibTypes, mib2json, prepareMib, toInt } from '@nibus/core';
import type { IMibDevice, IMibDeviceType } from '@nibus/mibs';
import { getMibNames } from '@nibus/mibs';
import type { WebContents } from 'electron';
import { dialog } from 'electron';
import Store from 'electron-store';

import type { ExternalMib, ExternalMibInfo } from '/@common/externalMib';

type MibStore = { definitions: ExternalMib[] };
let store: Store<MibStore> | undefined;

// Keep imported descriptions separate from activation and connection settings.
const getStore = () => (store ??= new Store<MibStore>({ name: 'external-mibs' }));

export const getExternalMibs = (): ExternalMib[] => getStore().get('definitions', []);

// Register before navigation, even if the remote host has not finished announcing itself.
const clients = new Set<WebContents>();

export function bindExternalMibs(contents: WebContents): void {
  contents.ipc.handle('getExternalMibs', event => {
    if (event.senderFrame !== contents.mainFrame) return [];
    clients.add(contents);
    return getExternalMibs();
  });
  contents.ipc.on('openExternalMib', event => {
    if (event.senderFrame === contents.mainFrame) void openExternalMib();
  });
  contents.ipc.on('removeExternalMib', (event, name: unknown) => {
    if (event.senderFrame === contents.mainFrame && typeof name === 'string') {
      void removeExternalMib(name);
    }
  });
  contents.once('destroyed', () => clients.delete(contents));
}

function appInfo({ data }: ExternalMib) {
  const mib = data as IMibDevice | undefined;
  const device = mib?.types?.[mib.device] as IMibDeviceType | undefined;
  return device?.appinfo;
}

const deviceType = (mib: ExternalMib): number => toInt(appInfo(mib)?.device_type);

export function listExternalMibs(): ExternalMibInfo[] {
  const builtIns = getMibNames();
  return getExternalMibs().map(mib => ({
    name: mib.name,
    deviceType: deviceType(mib),
    version: appInfo(mib)?.mib_version,
    builtIn: builtIns.includes(mib.name),
  }));
}

function saveExternalMibs(definitions: ExternalMib[], imported?: ExternalMib): void {
  getStore().set('definitions', definitions);
  const items = listExternalMibs();
  for (const contents of clients) {
    if (contents.isDestroyed()) continue;
    if (imported) contents.send('externalMib', imported);
    contents.send('externalMibsChanged', items);
  }
}

export async function removeExternalMib(name: string): Promise<void> {
  try {
    const item = listExternalMibs().find(mib => mib.name === name);
    if (!item) return;
    const { response } = await dialog.showMessageBox({
      type: 'question',
      message: item.builtIn
        ? `Вернуть встроенное описание «${name}»?`
        : `Удалить описание «${name}»?`,
      detail:
        'GMIB удалит сохранённую копию на этом компьютере. Исходный файл останется на диске. Изменение вступит в силу после перезапуска GMIB.',
      buttons: [item.builtIn ? 'Вернуть встроенное' : 'Удалить', 'Отмена'],
      cancelId: 1,
      defaultId: 1,
    });
    if (response !== 0) return;
    // Running NiBUS sessions keep their registered prototypes until restart.
    saveExternalMibs(getExternalMibs().filter(mib => mib.name !== name));
  } catch (error) {
    dialog.showErrorBox(
      'Не удалось удалить описание',
      error instanceof Error ? error.message : String(error),
    );
  }
}

export async function readExternalMib(path: string): Promise<ExternalMib> {
  const match = /^(.+)\.mib\.(json|xsd)$/i.exec(basename(path));
  if (!match) throw new Error('Выберите файл с расширением .mib.xsd или .mib.json.');
  const [, name, format] = match;
  const data: unknown =
    format.toLowerCase() === 'xsd'
      ? await mib2json(path)
      : JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  // Compile before persisting. Each GMIB preload has its own NiBUS registry.
  try {
    prepareMib(name, data);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Некорректное описание «${name}». Проверьте код типа устройства (device_type) и свойства.\n${reason}`,
      { cause: error },
    );
  }
  return { name, data };
}

export async function openExternalMib(): Promise<void> {
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Открыть MIB-файл',
      properties: ['openFile'],
      filters: [{ name: 'NiBUS (*.mib.xsd, *.mib.json)', extensions: ['xsd', 'json'] }],
    });
    if (canceled || !filePaths.length) return;
    const mib = await readExternalMib(filePaths[0]);
    const existing = getExternalMibs();
    const sameName =
      existing.some(item => item.name === mib.name) || getMibNames().includes(mib.name);
    const type = deviceType(mib);
    if (sameName || getMibTypes()[type] || existing.some(item => deviceType(item) === type)) {
      const { response } = await dialog.showMessageBox({
        type: 'question',
        message: sameName
          ? `Заменить описание «${mib.name}»?`
          : `Для типа 0x${type.toString(16)} уже есть описание. Загрузить «${mib.name}»?`,
        detail:
          'При совпадении типа и минимальной версии прошивки GMIB будет использовать новое описание.',
        buttons: [sameName ? 'Заменить' : 'Загрузить', 'Отмена'],
        cancelId: 1,
        defaultId: 1,
      });
      if (response !== 0) return;
    }
    saveExternalMibs([...getExternalMibs().filter(item => item.name !== mib.name), mib], mib);
    await dialog.showMessageBox({
      type: 'info',
      message: `Описание «${mib.name}» сохранено`,
      detail:
        'Тип доступен в поиске устройств. Чтобы обновить описание подключённого устройства, переподключите его.',
    });
  } catch (error) {
    dialog.showErrorBox(
      'Не удалось открыть MIB-файл',
      error instanceof Error ? error.message : String(error),
    );
  }
}
