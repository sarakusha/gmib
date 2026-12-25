import type { DeviceId } from '@nibus/core';
import { isAnyOf } from '@reduxjs/toolkit';
import debugFactory from 'debug';
import groupBy from 'lodash/groupBy';
import intersection from 'lodash/intersection';

import type { Aggregations, Health, Modules, ScreenHealth } from '/@common/helpers';
import {
  getFreshScreenHealth,
  Minihost3Selector,
  minmax,
  MINUTE,
  notEmpty,
  supportsMinihostTelemetry,
} from '/@common/helpers';
import { isRemoteSession } from '/@common/remote';
import type { OverheatProtection } from '/@common/config';

import screenApi, { parseLocation, selectScreen, selectScreens } from '../api/screens';

import { setProtectionProp, updateConfig } from './configSlice';
import { updateBrightness } from './configThunks';
import { overheatStopped } from './currentSlice';
import type { DeviceState } from './devicesSlice';
import { deviceBusy, deviceReady } from './devicesSlice';
import { startAppListening } from './listenerMiddleware';
import {
  filterDevicesByAddress,
  selectActiveOverheatReadings,
  selectAllDevices,
  selectBrightness,
  selectOverheatInterval,
  selectOverheatProtection,
} from './selectors';

import type { AppDispatch, AppThunk, RootState } from '.';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:health`);

type OverheatMonitor = { interval: number; timer: number };
let running = false;
let monitor: OverheatMonitor | undefined;

const calcAverage = (values: Iterable<number>): number => {
  let count = 0;
  let avg = 0;

  for (const value of values) {
    count += 1;
    avg += (value - avg) / count;
  }
  return Math.round(avg);
};

const calcMedian = (sorted: number[]): number => {
  if (sorted.length === 0) return 0;

  const half = Math.floor(sorted.length / 2);

  if (sorted.length % 2) return sorted[half];

  return Math.round((sorted[half - 1] + sorted[half]) / 2);
};

const calculateScreenHealth = (
  previous: ScreenHealth | undefined,
  aggregations: Aggregations,
  desiredBrightness: number,
  { aggregation, bottomBound, upperBound, step }: OverheatProtection,
  retainedLimit: number | undefined,
): ScreenHealth => {
  const temperature = aggregations[aggregation];
  if (temperature < bottomBound) {
    return { aggregations, maxBrightness: retainedLimit };
  }
  const previousTemperature = previous?.aggregations?.[aggregation] ?? temperature;
  let brightness = Math.min(
    previous?.maxBrightness ?? retainedLimit ?? desiredBrightness,
    desiredBrightness,
  );
  if (temperature >= upperBound || temperature > previousTemperature) brightness -= step;
  return { aggregations, maxBrightness: Math.max(brightness, 0) };
};

type GroupedByScreens = {
  screens: number[];
  devices: DeviceId[];
  missingDevice: boolean;
};

const groupDevicesByScreens = (state: RootState): GroupedByScreens[] => {
  const { data: screensData } = screenApi.endpoints.getScreens.select()(state);
  const screens = screensData ? selectScreens(screensData) : [];
  const allDevices = selectAllDevices(state);
  const series = screens
    .map(({ id, addresses = [] }) => {
      const matches = addresses
        .map(parseLocation)
        .filter(notEmpty)
        .map(({ address }) => filterDevicesByAddress(allDevices, address));
      return {
        screens: [id],
        devices: [...new Set(matches.flat().map(device => device.id))],
        missingDevice: matches.some(devices => !devices.length),
      };
    })
    .filter(({ devices, missingDevice }) => devices.length > 0 || missingDevice);
  const groupedByScreens: GroupedByScreens[] = [];
  // Keep the merged group in the queue so indirect overlaps are merged too.
  while (series.length > 0) {
    const item = series.shift();
    if (item === undefined) break;
    const container = series.find(({ devices }) => intersection(item.devices, devices).length > 0);
    if (!container) {
      groupedByScreens.push(item);
    } else {
      container.screens.push(...item.screens);
      container.devices = [...new Set([...container.devices, ...item.devices])];
      container.missingDevice ||= item.missingDevice;
      debug(
        `WARNING: screens ${container.screens
          .map(screenId => screensData && selectScreen(screensData, screenId))
          .filter(notEmpty)
          .map(({ name }) => name)
          .join(', ')} refer to the same device addresses`,
      );
    }
  }
  return groupedByScreens;
};

const groupDevicesByConnection = (devices: DeviceState[]): DeviceState[][] =>
  Object.values(groupBy(devices, 'path'));

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && !Number.isNaN(value);

type DeviceTemperatures = {
  temperatures: number[];
  complete: boolean;
};

const checkDevice = async ({ id }: DeviceState): Promise<DeviceTemperatures> => {
  const modules: Modules = await window.nibus
    .telemetry(id)
    .start({ selectors: [Minihost3Selector.Temperature] });
  const temperatures: number[] = [];
  let complete = true;
  for (const { info, error } of modules) {
    if (error !== undefined) complete = false;
    else if (isNumber(info?.t)) temperatures.push(info.t);
  }
  return { temperatures, complete };
};

const readDeviceTemperatures = async (
  source: OverheatMonitor,
  groups: GroupedByScreens[],
  state: RootState,
  dispatch: AppDispatch,
) => {
  const ids = new Set(groups.flatMap(group => group.devices));
  // Keep unsupported devices in the group so partial readings cannot confirm cooling.
  const connected = selectAllDevices(state).filter(
    device => device.connected && ids.has(device.id) && supportsMinihostTelemetry(device.mib),
  );
  const readings = new Map<DeviceId, DeviceTemperatures>();
  // Independent screens can still share a connection. Serialize all reads on that path.
  await Promise.all(
    groupDevicesByConnection(connected).map(async connection => {
      for (const device of connection) {
        if (monitor !== source) return;
        dispatch(deviceBusy(device.id));
        try {
          const reading = await checkDevice(device);
          if (reading.temperatures.length) readings.set(device.id, reading);
        } catch (error) {
          debug('temperature read failed for %s', device.id, error);
        } finally {
          dispatch(deviceReady(device.id));
        }
      }
    }),
  );
  return readings;
};

const checkTemperature =
  (source: OverheatMonitor): AppThunk<Promise<void>> =>
  async (dispatch, getState): Promise<void> => {
    if (isRemoteSession) throw new Error('Only local session');
    if (monitor !== source) return;
    const state = getState();
    const { data: screensData } = screenApi.endpoints.getScreens.select()(state);
    const overheatProtection = selectOverheatProtection(state);
    if (!overheatProtection || !selectOverheatInterval(state)) return;
    const desiredBrightness = selectBrightness(state);
    setImmediate(() => {
      const next = new Date();
      next.setMinutes(next.getMinutes() + overheatProtection.interval);
      debug(`the next overheating check is scheduled for ${next.toLocaleString()}`);
    });
    if (running) {
      debug('screens overheating check skipped');
      return;
    }
    running = true;

    try {
      debug('screens overheating check started...');
      const groups = groupDevicesByScreens(state);
      const readings = await readDeviceTemperatures(source, groups, state, dispatch);
      if (monitor !== source || !readings.size) return;

      const health: Health = (await window.config.get('health')) ?? { screens: {} };
      if (monitor !== source) return;
      health.screens ??= {};
      const activeHealth = selectActiveOverheatReadings(state, health);
      const now = Date.now();
      for (const { screens, devices, missingDevice } of groups) {
        const temperatures = devices.flatMap(id => readings.get(id)?.temperatures ?? []);
        if (!temperatures.length) continue;
        const incomplete = missingDevice || devices.some(id => !readings.get(id)?.complete);
        const sorted = temperatures.sort((a, b) => a - b);
        const maximum = sorted[sorted.length - 1];
        const average = calcAverage(sorted);
        const median = calcMedian(sorted);
        const { brightnessFactor = 1 } =
          (screensData && selectScreen(screensData, screens[0])) ?? {};
        for (const id of screens) {
          const previous = getFreshScreenHealth(activeHealth, id, overheatProtection.interval, now);
          // A partial recovery cannot confirm cooling, even if the last full poll has expired.
          health.screens[id] = {
            ...calculateScreenHealth(
              previous,
              [maximum, average, median],
              minmax(100, desiredBrightness * brightnessFactor),
              overheatProtection,
              incomplete ? activeHealth.screens[id]?.maxBrightness : undefined,
            ),
            timestamp: now,
          };
        }
      }
      const existingScreens = new Set(groups.flatMap(group => group.screens));
      for (const [id, screen] of Object.entries(health.screens)) {
        // Pin missed legacy readings to the old batch time before advancing it.
        const timestamp = screen.timestamp ?? health.timestamp;
        if (!existingScreens.has(Number(id)) || timestamp === undefined) delete health.screens[id];
        else screen.timestamp = timestamp;
      }
      health.timestamp = now;
      await window.config.set('health', health);
      if (monitor !== source) return;
      void dispatch(updateBrightness());
      debug('screens overheating check completed');
    } finally {
      running = false;
    }
  };

const updateOverheatProtection =
  (manual: boolean): AppThunk =>
  (dispatch, getState) => {
    const interval = selectOverheatInterval(getState());
    if (monitor?.interval === interval) return;
    if (monitor) {
      window.clearInterval(monitor.timer);
      monitor = undefined;
    }
    if (interval === undefined) {
      dispatch(overheatStopped(Date.now()));
      // updateConfig already requests brightness in configThunks.
      if (manual) void dispatch(updateBrightness());
      debug('overheat protection disabled');
      return;
    }
    // A restart at the same interval must invalidate the previous poll too.
    const nextMonitor: OverheatMonitor = {
      interval,
      timer: window.setInterval(() => {
        void dispatch(checkTemperature(nextMonitor)).catch(error =>
          debug('temperature check failed', error),
        );
      }, interval * MINUTE),
    };
    monitor = nextMonitor;
    const next = new Date();
    next.setMinutes(next.getMinutes() + interval);
    debug(`the next overheating check is scheduled for ${next.toLocaleString()}`);
  };

startAppListening({
  matcher: isAnyOf(setProtectionProp, updateConfig),
  effect(action, { dispatch }) {
    if (!isRemoteSession) dispatch(updateOverheatProtection(setProtectionProp.match(action)));
  },
});
