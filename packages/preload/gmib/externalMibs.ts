import { getMibPrototype, getMibTypes, prepareMib } from '@nibus/core/mib/devices';
import { ipcRenderer } from 'electron';
import sortBy from 'lodash/sortBy';
import { nanoid } from 'nanoid';

import type { ExternalMib } from '/@common/externalMib';
import { setMibTypes } from '/@renderer/store/mibsSlice';
import ipcDispatch from '../common/ipcDispatch';

// Metadata for connected devices must stay paired with the prototype they were created with.
const keys = new WeakMap<object, string>();
export const getMibKey = (prototype: object, name: string): string => keys.get(prototype) ?? name;

function register(mib: ExternalMib): void {
  try {
    prepareMib(mib.name, mib.data)();
    keys.set(getMibPrototype(mib.name), nanoid());
  } catch (error) {
    console.error('Не удалось загрузить сохранённое описание NiBUS', mib?.name, error);
  }
}

function updateTypes(): void {
  const types = Object.entries(getMibTypes())
    .filter(([type]) => type !== '0')
    .map(([value, entries]) => ({ value, name: entries.map(({ mib }) => mib).join(', ') }));
  ipcDispatch(setMibTypes(sortBy(types, 'name')));
}

export async function initializeExternalMibs(): Promise<void> {
  try {
    const saved: ExternalMib[] = await ipcRenderer.invoke('getExternalMibs');
    saved.forEach(register);
  } catch (error) {
    console.error('Не удалось прочитать сохранённые описания NiBUS', error);
  }
  updateTypes();
  ipcRenderer.on('externalMib', (_, mib: ExternalMib) => {
    register(mib);
    updateTypes();
  });
}
