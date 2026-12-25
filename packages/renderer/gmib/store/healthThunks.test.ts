import type { DeviceId } from '@nibus/core';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Health, Modules } from '/@common/helpers';
import { MINUTE } from '/@common/helpers';
import type * as screensApi from '../api/screens';

import configSlice, { setBrightness, setProtectionProp, updateConfig } from './configSlice';
import { updateBrightness } from './configThunks';
import currentSlice from './currentSlice';
import devicesSlice, { addDevice, deviceBusy, removeDevice, setConnected } from './devicesSlice';
import './healthThunks';
import listenerMiddleware from './listenerMiddleware';

const session = vi.hoisted(() => ({ isRemoteSession: false }));
vi.mock('/@common/remote', () => session);
vi.mock('./configThunks', () => ({ updateBrightness: vi.fn(() => () => {}) }));
vi.mock('../../common/authBaseQuery', () => ({ default: vi.fn() }));
const screens = vi.hoisted(
  () => [] as { id: number; addresses: string[]; brightnessFactor: number }[],
);
vi.mock('../api/screens', async importOriginal => {
  const { parseLocation } = await importOriginal<typeof screensApi>();
  return {
    default: { endpoints: { getScreens: { select: () => () => ({ data: screens }) } } },
    parseLocation,
    selectScreens: (data: typeof screens) => data,
    selectScreen: (data: typeof screens, id: number) => data.find(screen => screen.id === id),
  };
});

const samples = (...values: number[]): Modules => values.map((t, x) => ({ x, y: 0, info: { t } }));
const first = '1.2.3' as DeviceId;
const second = '1.2.4' as DeviceId;
const third = '1.2.5' as DeviceId;
const fourth = '1.2.6' as DeviceId;

function createMonitor() {
  const store = configureStore({
    reducer: {
      config: configSlice.reducer,
      current: currentSlice.reducer,
      devices: devicesSlice.reducer,
    },
    middleware: getDefault => getDefault().prepend(listenerMiddleware.middleware),
  });
  const setScreens = (...groups: string[][]) => {
    screens.length = 0;
    groups.forEach((addresses, i) => screens.push({ id: i + 1, addresses, brightnessFactor: 1 }));
  };
  const addMinihost = (id: DeviceId, path = 'COM1', mib = 'minihost3') => {
    screens[0].addresses.push(id);
    store.dispatch(
      addDevice({
        id,
        path,
        address: id,
        mib,
        connected: true,
        isEmptyAddress: false,
        props: {},
        isBusy: 0,
      }),
    );
  };
  setScreens([]);
  addMinihost(first);
  const read = vi.fn(async (_id: DeviceId) => samples(90));
  const telemetry = vi.fn((id: DeviceId) => ({ start: () => read(id) }));
  vi.stubGlobal('nibus', { telemetry });
  let health: Health = { screens: {} };
  const get = vi.fn(async () => structuredClone(health));
  const set = vi.fn(async (_key: string, value: Health) => {
    health = structuredClone(value);
  });
  vi.stubGlobal('config', { get, set });
  store.dispatch(setBrightness(80));
  const loadConfig = (enabled: boolean, interval = 15) => {
    const config = store.getState().config;
    store.dispatch(
      updateConfig({
        ...config,
        overheatProtection: { ...config.overheatProtection, enabled, interval },
      }),
    );
  };
  return {
    store,
    loadConfig,
    addMinihost,
    setScreens,
    telemetry,
    read,
    get,
    set,
    saved: () => health,
    busy: (id: DeviceId) => store.getState().devices.entities[id]?.isBusy,
    tick: () => vi.advanceTimersByTimeAsync(MINUTE),
  };
}

let monitor: ReturnType<typeof createMonitor>;
beforeEach(() => {
  vi.useFakeTimers();
  monitor = createMonitor();
});

afterEach(() => {
  session.isRemoteSession = false;
  monitor.store.dispatch(setProtectionProp(['enabled', false]));
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('overheat timer', () => {
  it('shares temperature but keeps the target of each screen in an overlapping group', async () => {
    monitor.setScreens([first], [first]);
    screens[1].brightnessFactor = 0.5;
    monitor.loadConfig(true, 1);
    await monitor.tick();
    expect(monitor.read).toHaveBeenCalledTimes(1);
    expect(monitor.saved().screens[1].maxBrightness).toBe(75);
    expect(monitor.saved().screens[2].maxBrightness).toBe(35);
  });

  it('starts on initial config and keeps the original deadline on reconnect', async () => {
    const { loadConfig, read, saved, tick } = monitor;
    loadConfig(true);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(14 * MINUTE);
    loadConfig(true);
    expect(vi.getTimerCount()).toBe(1);
    expect(read).not.toHaveBeenCalled();
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    expect(saved().screens[1].maxBrightness).toBe(75);
  });

  it('follows scheduled starts and stops and treats a zero interval as stopped', async () => {
    const { loadConfig, read, tick } = monitor;
    loadConfig(false, 1);
    await tick();
    expect(read).not.toHaveBeenCalled();
    loadConfig(true, 1);
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    loadConfig(false, 1);
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    loadConfig(true, 1);
    await tick();
    expect(read).toHaveBeenCalledTimes(2);
    loadConfig(true, 0);
    await tick();
    expect(read).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('replaces a manual interval on config changes and stops a manual timer', async () => {
    const { store, loadConfig, read, tick } = monitor;
    store.dispatch(setProtectionProp(['interval', 1]));
    store.dispatch(setProtectionProp(['enabled', true]));
    loadConfig(true, 2);
    await tick();
    expect(read).not.toHaveBeenCalled();
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    loadConfig(false, 2);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(read).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never creates a poll timer in a remote session', () => {
    session.isRemoteSession = true;
    monitor.loadConfig(true);
    monitor.store.dispatch(setProtectionProp(['interval', 1]));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('discards a late reply and skips queued devices after a quick restart', async () => {
    const { addMinihost, loadConfig, read, set, tick, busy, saved } = monitor;
    addMinihost(second);
    const reply = Promise.withResolvers<Modules>();
    read.mockImplementationOnce(() => reply.promise);
    loadConfig(true, 1);
    await tick();
    expect(busy(first)).toBe(1);
    loadConfig(false, 1);
    loadConfig(true, 1);
    reply.resolve(samples(90));
    await vi.advanceTimersByTimeAsync(0);
    expect(busy(first)).toBe(0);
    expect(read).toHaveBeenCalledTimes(1);
    expect(set).not.toHaveBeenCalled();
    expect(updateBrightness).not.toHaveBeenCalled();
    await tick();
    expect(read).toHaveBeenCalledTimes(3);
    expect(saved().screens[1].maxBrightness).toBe(75);
  });

  it('does not save a cancelled poll after reading the previous snapshot', async () => {
    const { loadConfig, get, set, tick } = monitor;
    const pending = Promise.withResolvers<Health>();
    get.mockImplementationOnce(() => pending.promise);
    loadConfig(true, 1);
    await tick();
    expect(get).toHaveBeenCalledTimes(1);
    loadConfig(false, 1);
    pending.resolve({ screens: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(set).not.toHaveBeenCalled();
    expect(updateBrightness).not.toHaveBeenCalled();
  });
});

describe('overheat protection', () => {
  beforeEach(() => {
    monitor.store.dispatch(setProtectionProp(['interval', 1]));
    monitor.store.dispatch(setProtectionProp(['enabled', true]));
  });

  it.each([
    { temperatures: [62, 100], maximum: 100, average: 81, median: 81 },
    { temperatures: [62, 70, 100], maximum: 100, average: 77, median: 70 },
    { temperatures: [-5, -12, -3], maximum: -3, average: -7, median: -5 },
    { temperatures: [62.5, 90.5, 101.5, 5.5], maximum: 101.5, average: 65, median: 77 },
    { temperatures: [63.5], maximum: 63.5, average: 64, median: 63.5 },
  ])('aggregates $temperatures', async ({ temperatures, maximum, average, median }) => {
    monitor.read.mockResolvedValueOnce(samples(...temperatures));
    await monitor.tick();
    expect(monitor.saved().screens[1].aggregations).toEqual([maximum, average, median]);
  });

  it('skips Minihost 2.06 without creating a temperature sample', async () => {
    const { addMinihost, setScreens, telemetry, set, tick } = monitor;
    addMinihost(second, 'COM1', 'minihost_v2.06');
    setScreens([second]);
    await tick();
    expect(telemetry).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(updateBrightness).not.toHaveBeenCalled();
  });

  it('can lower but not raise the limit with only the 2.06b part of a mixed screen', async () => {
    const { addMinihost, setScreens, telemetry, read, saved, tick } = monitor;
    addMinihost(second, 'COM1', 'minihost_v2.06');
    addMinihost(third, 'COM1', 'minihost_v2.06b');
    setScreens([second, third]);
    await tick();
    expect(telemetry).toHaveBeenCalledExactlyOnceWith(third);
    expect(saved().screens[1].maxBrightness).toBe(75);
    read.mockResolvedValue(samples(40));
    await tick();
    expect(telemetry.mock.calls).toEqual([[third], [third]]);
    expect(saved().screens[1]).toEqual({
      aggregations: [40, 40, 40],
      maxBrightness: 75,
      timestamp: Date.now(),
    });
  });

  it('uses confirmed modules for protection but waits for a full poll before lifting the limit', async () => {
    const { read, tick, saved } = monitor;
    const failed = { x: 1, y: 0, error: 'Не удалось выбрать модуль' };
    read.mockResolvedValueOnce(samples(40, 90));
    await tick();
    expect(saved().screens[1].maxBrightness).toBe(75);

    read.mockResolvedValueOnce([...samples(40), failed]);
    await tick();
    expect(saved().screens[1]).toEqual({
      aggregations: [40, 40, 40],
      maxBrightness: 75,
      timestamp: Date.now(),
    });

    read.mockResolvedValueOnce([...samples(95), failed]);
    await tick();
    expect(saved().screens[1].maxBrightness).toBe(70);
    read.mockResolvedValueOnce(samples(40, 40));
    await tick();
    expect(saved().screens[1].maxBrightness).toBeUndefined();
  });

  it.each([undefined, NaN, Infinity, -Infinity])(
    'does not confirm cooling when a module returns %s without an error',
    async t => {
      const { read, tick, saved } = monitor;
      read.mockResolvedValueOnce(samples(40, 90));
      await tick();
      expect(saved().screens[1].maxBrightness).toBe(75);

      read.mockResolvedValueOnce([...samples(0), { x: 1, y: 0, info: { t } }]);
      await tick();
      expect(saved().screens[1]).toEqual({
        aggregations: [0, 0, 0],
        maxBrightness: 75,
        timestamp: Date.now(),
      });

      read.mockResolvedValueOnce(samples(0, -0.5));
      await tick();
      expect(saved().screens[1].maxBrightness).toBeUndefined();
    },
  );

  it('keeps a module selection failure local to screens sharing the affected Minihost', async () => {
    const { addMinihost, setScreens, read, tick, saved } = monitor;
    addMinihost(second, 'COM1', 'minihost_v2.06b');
    addMinihost(third);
    setScreens([first, second], [second], [third]);
    await tick();
    read.mockImplementation(id => {
      const modules = samples(40);
      if (id === second) modules.push({ x: 1, y: 0, error: 'Не удалось выбрать модуль' });
      return Promise.resolve(modules);
    });
    await tick();
    expect(saved().screens[1].maxBrightness).toBe(75);
    expect(saved().screens[2].maxBrightness).toBe(75);
    expect(saved().screens[3].maxBrightness).toBeUndefined();
  });

  it('recovers after a disconnect and releases only its own busy count', async () => {
    const { store, read, tick, busy, set, saved } = monitor;
    store.dispatch(deviceBusy(first));
    read.mockRejectedValueOnce(new Error('disconnected'));
    await tick();
    expect(busy(first)).toBe(1);
    expect(set).not.toHaveBeenCalled();
    await tick();
    expect(read).toHaveBeenCalledTimes(2);
    expect(busy(first)).toBe(1);
    expect(saved().screens[1].maxBrightness).toBe(75);
  });

  it('combines a chain of shared devices but leaves an independent screen alone', async () => {
    const { addMinihost, setScreens, read, tick, saved } = monitor;
    addMinihost(second);
    addMinihost(third);
    addMinihost(fourth);
    setScreens([first], [third], [fourth], [first, second], [second, third]);
    const values = new Map([
      [first, 90],
      [second, 60],
      [third, 30],
      [fourth, 40],
    ]);
    read.mockImplementation(async id => samples(values.get(id)!));
    await tick();
    expect(read).toHaveBeenCalledTimes(4);
    for (const id of [1, 2, 4, 5]) {
      expect(saved().screens[id]).toEqual({
        aggregations: [90, 60, 60],
        maxBrightness: 75,
        timestamp: Date.now(),
      });
    }
    expect(saved().screens[3]).toEqual({ aggregations: [40, 40, 40], timestamp: Date.now() });
  });

  it('counts each device once even when selected at multiple offsets', async () => {
    const { addMinihost, setScreens, read, tick, saved } = monitor;
    addMinihost(second);
    setScreens([first, first, `${first}+16,0:64x32`, `${second}+80,0:64x32`]);
    read.mockImplementation(async id => samples(id === first ? 90 : 40));
    await tick();
    expect(read).toHaveBeenCalledTimes(2);
    expect(saved().screens[1].aggregations).toEqual([90, 65, 65]);
  });

  it('serializes independent screens on one connection and polls other connections in parallel', async () => {
    const { addMinihost, setScreens, read, tick, saved, set } = monitor;
    addMinihost(second);
    addMinihost(third, 'COM2');
    setScreens([first], [second], [third]);
    const slow = Promise.withResolvers<Modules>();
    read.mockImplementation(async id =>
      id === first ? slow.promise : samples(id === second ? 40 : 90),
    );
    await tick();
    const started = read.mock.calls.map(([id]) => id);
    const writes = set.mock.calls.length;
    slow.reject(new Error('offline'));
    await vi.advanceTimersByTimeAsync(0);
    expect(started.sort()).toEqual([first, third]);
    expect(writes).toBe(0);
    expect(read).toHaveBeenLastCalledWith(second);
    expect(set).toHaveBeenCalledTimes(1);
    expect(saved().screens[1]).toBeUndefined();
    expect(saved().screens[2].maxBrightness).toBeUndefined();
    expect(saved().screens[3].maxBrightness).toBe(75);
  });

  it('keeps previous readings and time when a poll yields no valid temperatures', async () => {
    const { tick, read, saved, set } = monitor;
    await tick();
    const previous = structuredClone(saved());
    read.mockRejectedValueOnce(new Error('offline'));
    await tick();
    read.mockResolvedValueOnce([{ x: 0, y: 0, error: 'unavailable' }]);
    await tick();
    read.mockResolvedValueOnce([]);
    await tick();
    read.mockResolvedValueOnce([...samples(NaN, Infinity, -Infinity), { x: 3, y: 0, info: {} }]);
    await tick();
    expect(read).toHaveBeenCalledTimes(5);
    expect(saved()).toEqual(previous);
    expect(previous.timestamp).toBeDefined();
    expect(set).toHaveBeenCalledTimes(1);
    expect(updateBrightness).toHaveBeenCalledTimes(1);
  });

  it('retains the last measurement for a missing device until its screen is removed', async () => {
    const { addMinihost, setScreens, store, tick, saved } = monitor;
    addMinihost(second);
    setScreens([first], [second]);
    await tick();
    const previous = structuredClone(saved().screens[2]);
    store.dispatch(removeDevice(second));
    await tick();
    expect(saved().screens[2]).toEqual(previous);
    expect(saved().screens[1].timestamp).toBe(Date.now());
    setScreens([first]);
    await tick();
    expect(saved().screens[2]).toBeUndefined();
  });

  it('retains the limit when only part of the screen reconnects after a missed poll', async () => {
    const { addMinihost, read, store, tick, saved } = monitor;
    addMinihost(second);
    await tick();
    store.dispatch(setConnected([first, false]));
    store.dispatch(setConnected([second, false]));
    await tick();
    store.dispatch(setConnected([second, true]));
    read.mockResolvedValue(samples(40));
    await tick();
    expect(saved().screens[1].maxBrightness).toBe(75);
    store.dispatch(removeDevice(first));
    await tick();
    expect(saved().screens[1].maxBrightness).toBe(75);
  });

  it('continues on the same connection without relaxing a limit on partial readings', async () => {
    const { addMinihost, read, tick, saved, busy } = monitor;
    addMinihost(second);
    await tick();
    expect(saved().screens[1].maxBrightness).toBe(75);
    read.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(samples(40));
    await tick();
    expect(read).toHaveBeenLastCalledWith(second);
    expect(saved().screens[1]).toEqual({
      aggregations: [40, 40, 40],
      maxBrightness: 75,
      timestamp: Date.now(),
    });
    expect(busy(first)).toBe(0);
    expect(busy(second)).toBe(0);
    read.mockRejectedValueOnce(new Error('offline'));
    await tick();
    expect(saved().screens[1].maxBrightness).toBe(70);
    read.mockResolvedValue(samples(40));
    await tick();
    expect(saved().screens[1].maxBrightness).toBeUndefined();
  });

  it('waits for the other connection after a failure before allowing another poll', async () => {
    const { addMinihost, read, tick, busy, set } = monitor;
    addMinihost(second, 'COM2');
    const slow = Promise.withResolvers<Modules>();
    read.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(() => slow.promise);
    await tick();
    expect(busy(first)).toBe(0);
    expect(busy(second)).toBe(1);
    await tick();
    expect(read).toHaveBeenCalledTimes(2);
    expect(set).not.toHaveBeenCalled();
    slow.resolve(samples(90));
    await vi.advanceTimersByTimeAsync(0);
    expect(busy(second)).toBe(0);
    expect(set).toHaveBeenCalledTimes(1);
    await tick();
    expect(read).toHaveBeenCalledTimes(4);
  });

  it.each(['get', 'set'] as const)('resumes after a failed health %s', async operation => {
    monitor[operation].mockRejectedValueOnce(new Error('storage unavailable'));
    await monitor.tick();
    expect(updateBrightness).not.toHaveBeenCalled();
    await monitor.tick();
    expect(monitor.read).toHaveBeenCalledTimes(2);
    expect(monitor.saved().screens[1].maxBrightness).toBe(75);
    expect(updateBrightness).toHaveBeenCalledTimes(1);
  });

  it('waits for the single health write before updating brightness and polling again', async () => {
    const { tick, set, read } = monitor;
    const write = Promise.withResolvers<void>();
    set.mockImplementationOnce(() => write.promise);
    await tick();
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledTimes(1);
    expect(updateBrightness).not.toHaveBeenCalled();
    write.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(updateBrightness).toHaveBeenCalledTimes(1);
    await tick();
    expect(read).toHaveBeenCalledTimes(2);
  });
});
