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
import configSlice, { setBrightness, setProtectionProp, updateConfig } from './configSlice';
import currentSlice from './currentSlice';
import { updateBrightness } from './configThunks';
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
      {
        id: 1,
        addresses: [first],
        brightnessFactor: firstFactor,
        brightness: 43,
        useExternalKnob: true,
      },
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

async function prepareMonitor(factor = 1, initial: StoredHealth = { screens: {} }) {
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
  vi.stubGlobal('setLogLevel', vi.fn());
  vi.stubGlobal('nibus', {
    sendConfig: vi.fn(),
    telemetry: (id: DeviceId) => ({
      start: async (): Promise<Modules> => readings[id].map((t, x) => ({ x, y: 0, info: { t } })),
    }),
    setDeviceValue: (id: DeviceId) => (name: string, value: number) => command(id, name, value),
  });
  // IPC returns independent copies. Hold the first write until both limits are ready.
  const save = Promise.withResolvers<void>();
  let stored = initial;
  const set = vi.fn(async (_key: string, health: Health) => {
    const snapshot = encodeStoredHealth(structuredClone(health));
    await save.promise;
    stored = snapshot;
  });
  const get = vi.fn(async () => decodeStoredHealth(structuredClone(stored)));
  vi.stubGlobal('config', { get, set });

  return {
    store,
    readings,
    command,
    save,
    get,
    set,
    saved: () => decodeStoredHealth(stored),
    tick: () => vi.advanceTimersByTimeAsync(MINUTE),
  };
}

async function createMonitor(factor = 1, initial?: StoredHealth) {
  const monitor = await prepareMonitor(factor, initial);
  monitor.store.dispatch(setProtectionProp(['interval', 1]));
  monitor.store.dispatch(setProtectionProp(['enabled', true]));
  return monitor;
}

it('sends the first reduced brightness at the configured deadline without manual changes', async () => {
  const { store, command, save, set } = await prepareMonitor();
  const { config } = store.getState();
  store.dispatch(
    updateConfig({
      ...config,
      overheatProtection: { ...config.overheatProtection, enabled: true, interval: 15 },
    }),
  );
  save.resolve();
  await vi.advanceTimersByTimeAsync(15 * MINUTE - 1);
  expect(set).not.toHaveBeenCalled();
  expect(command).toHaveBeenCalledWith(first, 'brightness', 80);
  command.mockClear();
  await vi.advanceTimersByTimeAsync(1);
  expect(set).toHaveBeenCalledTimes(1);
  expect(command).toHaveBeenCalledWith(first, 'brightness', 75);
  expect(command).toHaveBeenCalledWith(second, 'brightness', 75);
});

it.each(['switch', 'schedule', 'zero interval'])(
  'restores desired brightness when stopped by %s and keeps the readings',
  async reason => {
    const { store, command, save, get, saved, tick } = await createMonitor();
    save.resolve();
    await tick();
    expect(command).toHaveBeenCalledWith(first, 'brightness', 75);
    const previous = saved();
    await vi.advanceTimersByTimeAsync(1000);
    command.mockClear();
    get.mockClear();
    if (reason === 'schedule') {
      const { config } = store.getState();
      store.dispatch(
        updateConfig({
          ...config,
          overheatProtection: { ...config.overheatProtection, enabled: false },
        }),
      );
    } else {
      store.dispatch(setProtectionProp(reason === 'switch' ? ['enabled', false] : ['interval', 0]));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(command).toHaveBeenCalledWith(first, 'brightness', 80);
    expect(command).toHaveBeenCalledWith(second, 'brightness', 80);
    await tick();
    expect(command).toHaveBeenCalledTimes(2);
    expect(get).not.toHaveBeenCalled();
    expect(saved()).toEqual(previous);
  },
);

it('ignores a write that finishes after protection was stopped and restarted', async () => {
  const { store, tick, command, save, set, saved } = await createMonitor();
  await tick();
  expect(set).toHaveBeenCalledTimes(1);
  store.dispatch(setProtectionProp(['enabled', false]));
  store.dispatch(setProtectionProp(['enabled', true]));
  await vi.advanceTimersByTimeAsync(1000);
  command.mockClear();
  save.resolve();
  await vi.advanceTimersByTimeAsync(1000);
  expect(saved().screens[1].aggregations).toEqual([90, 90, 90]);
  expect(command).not.toHaveBeenCalled();
  store.dispatch(setBrightness(80));
  await vi.advanceTimersByTimeAsync(0);
  expect(command).toHaveBeenCalledWith(first, 'brightness', 80);
  command.mockClear();
  await tick();
  expect(command).toHaveBeenCalledWith(first, 'brightness', 75);
  expect(set).toHaveBeenCalledTimes(2);
});

it('drops an outstanding brightness lookup if protection is disabled', async () => {
  const { store, tick, command, save, get, saved } = await createMonitor();
  save.resolve();
  await tick();
  await vi.advanceTimersByTimeAsync(1000);
  command.mockClear();
  const lookup = Promise.withResolvers<Health>();
  get.mockImplementationOnce(() => lookup.promise);
  store.dispatch(setBrightness(85));
  await vi.advanceTimersByTimeAsync(0);
  store.dispatch(setProtectionProp(['enabled', false]));
  await vi.advanceTimersByTimeAsync(1000);
  expect(command).toHaveBeenCalledWith(first, 'brightness', 85);
  command.mockClear();
  lookup.resolve(saved());
  await vi.advanceTimersByTimeAsync(1000);
  expect(command).not.toHaveBeenCalled();
});

it.each([
  { factor: 0, target: 43 },
  { factor: 0, knob: 28, target: 30 },
  { factor: 0.333, target: 27 },
  { factor: 1.5, target: 100 },
])(
  'starts from the commanded integer percent for $factor and knob $knob',
  async ({ factor, knob, target }) => {
    const { store, readings, command, save, saved, tick } = await prepareMonitor(factor);
    const { config } = store.getState();
    store.dispatch(
      updateConfig({
        ...config,
        hid: { VID: 1, PID: 2, brightness: knob, minBrightness: 30 },
        overheatProtection: { ...config.overheatProtection, enabled: true, interval: 1 },
      }),
    );
    save.resolve();
    await tick();
    expect(saved().screens[1].maxBrightness).toBe(target - 5);
    expect(command).toHaveBeenCalledWith(first, 'brightness', target - 5);
    command.mockClear();
    readings[first] = [40];
    await tick();
    expect(command).toHaveBeenCalledWith(first, 'brightness', target);
  },
);

it.each([AggregationType.Maximum, AggregationType.Average, AggregationType.Median])(
  'keeps independent screen limits separate with aggregation %i',
  async aggregation => {
    const { store, readings, command, save, saved, tick } = await createMonitor(0.5);
    store.dispatch(setProtectionProp(['aggregation', aggregation]));
    readings[second] = [40];
    save.resolve();
    await tick();
    expect(saved().screens[1]).toEqual({
      aggregations: [90, 90, 90],
      maxBrightness: 35,
      timestamp: Date.now(),
    });
    expect(saved().screens[2]).toEqual({ aggregations: [40, 40, 40], timestamp: Date.now() });
    expect(command).toHaveBeenCalledTimes(2);
    expect(command).toHaveBeenCalledWith(first, 'brightness', 35);
    expect(command).toHaveBeenCalledWith(second, 'brightness', 80);
  },
);

it('keeps the strictest active limit on a shared Minihost even when only the brighter screen changes', async () => {
  const { store, command, save, tick } = await createMonitor(0.25);
  store.dispatch(
    screenApi.util.updateQueryData('getScreens', undefined, data => {
      data.entities[2].addresses?.push(`${first}+32,0:64x32`);
    }),
  );
  save.resolve();
  await tick();
  expect(command).toHaveBeenCalledTimes(2);
  expect(command).toHaveBeenCalledWith(first, 'brightness', 15);
  expect(command).toHaveBeenCalledWith(second, 'brightness', 75);
  command.mockClear();
  await vi.advanceTimersByTimeAsync(34);
  await store.dispatch(updateBrightness(2));
  expect(command).toHaveBeenCalledWith(first, 'brightness', 15);
  expect(command).toHaveBeenCalledWith(second, 'brightness', 75);
  command.mockClear();
  await vi.advanceTimersByTimeAsync(34);
  await store.dispatch(updateBrightness(1));
  expect(command).toHaveBeenCalledExactlyOnceWith(first, 'brightness', 15);
});

it('expires a silent screen at two intervals even when another screen keeps reporting', async () => {
  const { readings, command, save, set, saved, tick } = await createMonitor();
  save.resolve();
  readings[second] = [40];
  await tick();
  const measuredAt = Date.now();
  expect(command).toHaveBeenCalledWith(first, 'brightness', 75);

  readings[first] = [];
  readings[second] = [90];
  command.mockClear();
  await tick();
  expect(command).toHaveBeenCalledWith(first, 'brightness', 75);
  expect(command).toHaveBeenCalledWith(second, 'brightness', 75);
  command.mockClear();
  await tick();
  expect(command).toHaveBeenCalledWith(first, 'brightness', 80);
  expect(command).toHaveBeenCalledWith(second, 'brightness', 70);
  expect(saved().screens[1].timestamp).toBe(measuredAt);
  expect(saved().screens[2].timestamp).toBe(Date.now());
  expect(saved().timestamp).toBe(Date.now());

  // The recovered screen starts from desired brightness, not its expired limit.
  command.mockClear();
  readings[first] = [90.5];
  await tick();
  expect(command).toHaveBeenCalledWith(first, 'brightness', 75);
  expect(saved().screens[1].timestamp).toBe(Date.now());
  expect(set).toHaveBeenCalledTimes(4);
});

it('uses the original snapshot time for a legacy screen that misses the first poll', async () => {
  const timestamp = Date.now();
  const { readings, command, save, saved, tick } = await createMonitor(1, {
    timestamp,
    screens: { 1: { aggregations: [90, 90, 90], maxBrightness: 55 } },
  });
  readings[first] = [];
  save.resolve();
  await tick();
  expect(command).toHaveBeenCalledWith(first, 'brightness', 55);
  expect(saved().screens[1].timestamp).toBe(timestamp);
  command.mockClear();
  await tick();
  expect(command).toHaveBeenCalledWith(first, 'brightness', 80);
});

it('does not activate an undated legacy limit when only another screen responds', async () => {
  const { readings, command, save, tick } = await createMonitor(1, {
    screens: { 1: { aggregations: [90, 90, 90], maxBrightness: 55 } },
  });
  readings[first] = [];
  save.resolve();
  await tick();
  expect(command).toHaveBeenCalledWith(first, 'brightness', 80);
  expect(command).toHaveBeenCalledWith(second, 'brightness', 75);
});

it('applies overheat limits to NiBUS commands only after saving the full poll', async () => {
  const { readings, command, save, set, tick } = await createMonitor();
  await tick();
  expect(command).not.toHaveBeenCalled();
  expect(set).toHaveBeenCalledExactlyOnceWith('health', {
    timestamp: Date.now(),
    screens: {
      1: { aggregations: [90, 90, 90], maxBrightness: 75, timestamp: Date.now() },
      2: { aggregations: [90, 90, 90], maxBrightness: 75, timestamp: Date.now() },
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
