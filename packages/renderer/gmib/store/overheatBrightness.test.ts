import type { DeviceId } from '@nibus/core';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, expect, it, vi } from 'vitest';

import { AggregationType } from '/@common/config';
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
const first = '1.2.3' as DeviceId;
const second = '1.2.4' as DeviceId;
let firstFactor = 1;
vi.mock('../../common/authBaseQuery', () => ({
  default: async () => ({
    data: [
      { id: 1, addresses: [first], brightnessFactor: firstFactor },
      { id: 2, addresses: [second], brightnessFactor: 1 },
    ],
  }),
}));

let stop: () => void;
afterEach(async () => {
  stop();
  // Let the debounced brightness action finish before restoring the clock.
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function createMonitor(factor = 1) {
  vi.useFakeTimers();
  firstFactor = factor;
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
  stop = () => {
    store.dispatch(setProtectionProp(['enabled', false]));
    store.dispatch(screenApi.util.resetApiState());
  };
  await store.dispatch(screenApi.endpoints.getScreens.initiate()).unwrap();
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

  const readings = { [first]: [90, 90], [second]: [90, 90] };
  const command = vi.fn();
  vi.stubGlobal('nibus', {
    sendConfig: vi.fn(),
    telemetry: (id: DeviceId) => ({
      start: async (): Promise<Modules> => readings[id].map((t, x) => ({ x, y: 0, info: { t } })),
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
  return {
    store,
    readings,
    command,
    save,
    set,
    saved: () => decodeStoredHealth(stored),
    tick: () => vi.advanceTimersByTimeAsync(MINUTE),
  };
}

it.each([AggregationType.Maximum, AggregationType.Average, AggregationType.Median])(
  'keeps independent screen limits separate with aggregation %i',
  async aggregation => {
    const { store, readings, command, save, saved, tick } = await createMonitor(0.5);
    store.dispatch(setProtectionProp(['aggregation', aggregation]));
    readings[second] = [40];
    save.resolve();
    await tick();
    expect(saved().screens[1]).toEqual({ aggregations: [90, 90, 90], maxBrightness: 35 });
    expect(saved().screens[2]).toEqual({ aggregations: [40, 40, 40] });
    expect(command).toHaveBeenCalledTimes(2);
    expect(command).toHaveBeenCalledWith(first, 'brightness', 35);
    expect(command).toHaveBeenCalledWith(second, 'brightness', 80);
  },
);

it('applies overheat limits to NiBUS commands only after saving the full poll', async () => {
  const { readings, command, save, set, tick } = await createMonitor();
  await tick();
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
    readings[first] = [temperature];
    readings[second] = [temperature];
    await tick();
    expectBrightness(expectedBrightness);
  };
  await poll(90.5, 70);
  await poll(40, 80);
  // Both temperatures round to 71. Protection must still see the rise.
  await poll(70.5, 75);
  await poll(70.6, 70);
  await poll(70.6, 70);
  expect(set).toHaveBeenCalledTimes(6);
});
