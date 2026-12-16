import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

import { getMibTypes, mib2json, toInt } from '@nibus/core';
import { prepareMib } from '@nibus/core/mib/devices';
import type { IMibDevice, IMibDeviceType } from '@nibus/mibs';
import { getMibNames } from '@nibus/mibs';
import type { WebContents } from 'electron';
import { dialog } from 'electron';
import Store from 'electron-store';

import type { ExternalMib } from '/@common/externalMib';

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
  contents.once('destroyed', () => clients.delete(contents));
}

function deviceType({ data }: ExternalMib): number {
  const mib = data as IMibDevice | undefined;
  const device = mib?.types?.[mib.device] as IMibDeviceType | undefined;
  return toInt(device?.appinfo?.device_type);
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
    getStore().set('definitions', [
      ...getExternalMibs().filter(item => item.name !== mib.name),
      mib,
    ]);
    for (const contents of clients) {
      if (!contents.isDestroyed()) contents.send('externalMib', mib);
    }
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
