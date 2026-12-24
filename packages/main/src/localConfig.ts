import { app, ipcMain } from 'electron';

import debugFactory from 'debug';
import Store from 'electron-store';

import type { Health } from '/@common/helpers';

import { decodeStoredHealth, encodeStoredHealth } from './healthStorage';
import { isRendererConfigKey } from './localConfigAccess';
import { localConfigSchema, type StoredLocalConfig } from './localConfigSchema';

export const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:config`);

const localConfig = new Store<StoredLocalConfig>({
  name: `${import.meta.env.VITE_APP_NAME}-local`,
  schema: localConfigSchema,
  clearInvalidConfig: true,
  watch: true,
});

void app.whenReady().then(() => {
  ipcMain.handle('getLocalConfig', (_, name: unknown) => {
    if (!isRendererConfigKey(name)) throw new Error('Unsupported local configuration key');
    if (name === 'health') return decodeStoredHealth(localConfig.get(name));
    return localConfig.get(name);
  });
  ipcMain.handle('setLocalConfig', (_, name: unknown, value: unknown) => {
    if (!isRendererConfigKey(name)) throw new Error('Unsupported local configuration key');
    // The schema validates the unknown IPC value before persisting it.
    if (name === 'health') {
      localConfig.set(name, encodeStoredHealth(value as Health));
    } else {
      localConfig.set(name, value as Exclude<StoredLocalConfig[typeof name], undefined>);
    }
  });
});

export default localConfig;
