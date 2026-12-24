import type { DeviceId } from '@nibus/core';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, expect, it, vi } from 'vitest';

import type { Health, Modules } from '/@common/helpers';
import { MINUTE } from '/@common/helpers';
import {
  decodeStoredHealth,
  encodeStoredHealth,
  type StoredHealth,
} from '../../../main/src/healthStorage';
import screenApi from '../api/screens';
import configSlice, { setProtectionProp } from './configSlice';
import currentSlice from './currentSlice';
import devicesSlice, { addDevice } from './devicesSlice';
import './healthThunks';
import listenerMiddleware from './listenerMiddleware';

vi.mock('/@common/remote', () => ({ isRemoteSession: false, version: undefined }));
vi.mock('../api/novastar', () => ({
  default: { endpoints: { getNovastars: { select: () => () => ({}) } } },
}));
vi.mock('../../common/authBaseQuery', () => ({
  default: async () => ({
    data: [
      { id: 1, addresses: ['1.2.3'], brightnessFactor: 1 },
      { id: 2, addresses: ['1.2.4'], brightnessFactor: 1 },
    ],
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('applies overheat limits to NiBUS commands only after saving the full poll', async () => {
  vi.useFakeTimers();
  const store = configureStore({
    reducer: {
      config: configSlice.reducer,
      current: currentSlice.reducer,
      devices: devicesSlice.reducer,
      [screenApi.reducerPath]: screenApi.reducer,
    },
    preloadedState: { config: { ...configSlice.getInitialState(), brightness: 80 } },
    middleware: getDefault =>
      getDefault().prepend(listenerMiddleware.middleware).concat(screenApi.middleware),
  });
  await store.dispatch(screenApi.endpoints.getScreens.initiate()).unwrap();
  const first = '1.2.3' as DeviceId;
  const second = '1.2.4' as DeviceId;
  for (const id of [first, second]) {
    store.dispatch(
      addDevice({
        id,
        path: 'COM1',
        address: id,
        mib: 'minihost3',
        connected: true,
        isEmptyAddress: false,
        props: {},
        isBusy: 0,
      }),
    );
  }

  // Use identical readings to check the write order independently of screen grouping.
  let readings = [90, 90];
  const command = vi.fn();
  vi.stubGlobal('nibus', {
    sendConfig: vi.fn(),
    telemetry: () => ({
      start: async (): Promise<Modules> => readings.map((t, x) => ({ x, y: 0, info: { t } })),
    }),
    setDeviceValue: (id: DeviceId) => (name: string, value: number) => command(id, name, value),
  });
  // IPC returns independent copies. Hold the first write until both limits are ready.
  const save = Promise.withResolvers<void>();
  let stored: StoredHealth = { screens: {} };
  const set = vi.fn(async (_key: string, health: Health) => {
    const snapshot = encodeStoredHealth(structuredClone(health));
    await save.promise;
    stored = snapshot;
  });
  vi.stubGlobal('config', { get: async () => decodeStoredHealth(structuredClone(stored)), set });

  store.dispatch(setProtectionProp(['interval', 1]));
  store.dispatch(setProtectionProp(['enabled', true]));
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(command).not.toHaveBeenCalled();
  expect(set).toHaveBeenCalledExactlyOnceWith('health', {
    timestamp: Date.now(),
    screens: {
      1: { aggregations: [90, 90, 90], maxBrightness: 75 },
      2: { aggregations: [90, 90, 90], maxBrightness: 75 },
    },
  });

  const expectBrightness = (value: number) => {
    expect(command).toHaveBeenCalledTimes(2);
    expect(command).toHaveBeenCalledWith(first, 'brightness', value);
    expect(command).toHaveBeenCalledWith(second, 'brightness', value);
    command.mockClear();
  };
  save.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expectBrightness(75);

  const poll = async (temperature: number, expectedBrightness: number) => {
    readings = [temperature];
    await vi.advanceTimersByTimeAsync(MINUTE);
    expectBrightness(expectedBrightness);
  };
  await poll(90.5, 70);
  await poll(40, 80);
  // Both temperatures round to 71. Protection must still see the rise.
  await poll(70.5, 75);
  await poll(70.6, 70);
  await poll(70.6, 70);
  expect(set).toHaveBeenCalledTimes(6);
  store.dispatch(setProtectionProp(['enabled', false]));
});
