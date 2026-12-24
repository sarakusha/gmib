import type { DeviceId } from '@nibus/core';
import Address from '@nibus/core/Address';
// import { series as pMap } from '@novastar/codec';
import debugFactory from 'debug';
import flatten from 'lodash/flatten';
import groupBy from 'lodash/groupBy';
import intersection from 'lodash/intersection';

import type { Aggregations, Health, Modules, ScreenHealth } from '/@common/helpers';
import { Minihost3Selector, minmax, MINUTE, notEmpty } from '/@common/helpers';
import { isRemoteSession } from '/@common/remote';
import { type OverheatProtection, reAddress } from '/@common/config';

import screenApi, { selectScreen, selectScreens } from '../api/screens';

import { setProtectionProp } from './configSlice';
import { updateBrightness } from './configThunks';
import type { DeviceState } from './devicesSlice';
import { deviceBusy, deviceReady } from './devicesSlice';
import { startAppListening } from './listenerMiddleware';
import {
  filterDevicesByAddress,
  selectAllDevices,
  selectBrightness,
  selectDeviceById,
  selectOverheatProtection,
} from './selectors';

import type { AppDispatch, AppThunk, RootState } from '.';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:health`);

function pMap<T, R>(
  array: ReadonlyArray<T>,
  action: (item: T, index: number, arr: ReadonlyArray<T>, results: ReadonlyArray<R>) => Promise<R>,
): Promise<R[]> {
  return array.reduce<Promise<R[]>>(
    (acc, item, index) =>
      acc.then(async items => {
        const result = await action(item, index, array, items);
        return [...items, result];
      }),
    Promise.resolve<R[]>([]),
  );
}

let running = false;
let currentInterval: number | undefined;
let monitorTimeout: number | undefined;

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
  // const screens = selectScreens(state);
  const allDevices = selectAllDevices(state);
  const series = screens
    .map(({ id, addresses = [] }) => {
      const matches = addresses
        .filter(address => reAddress.test(address))
        .map(address => filterDevicesByAddress(allDevices, new Address(address)));
      return {
        screens: [id],
        devices: flatten(matches).map(device => device.id),
        missingDevice: matches.some(devices => !devices.length),
      };
    })
    .filter(({ devices }) => devices.length > 0);
  const groupedByScreens: GroupedByScreens[] = [];
  /*
  If there is an overlap of devices, we combine the groups
   */
  while (series.length > 0) {
    const item = series.shift();
    if (item === undefined) break;
    // const [item] = series.splice(0, 1);
    const container = series.find(
      ({ devices }) => intersection([item.devices, devices]).length > 0,
    );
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

const checkDevice = async ({ id }: DeviceState): Promise<number[]> => {
  const res = await window.nibus
    .telemetry(id)
    .start({ selectors: [Minihost3Selector.Temperature] });
  return res.map((module: Modules[number]) => module.info?.t).filter(isNumber);
};

const readGroupTemperatures = async (
  { screens, devices, missingDevice }: GroupedByScreens,
  state: RootState,
  dispatch: AppDispatch,
) => {
  const connected = devices
    .map(id => selectDeviceById(state, id))
    .filter(notEmpty)
    .filter(device => device.connected);
  const results = await Promise.all(
    groupDevicesByConnection(connected).map(connection =>
      pMap(connection, async device => {
        dispatch(deviceBusy(device.id));
        try {
          return await checkDevice(device);
        } catch (error) {
          debug('temperature read failed for %s', device.id, error);
          return [];
        } finally {
          dispatch(deviceReady(device.id));
        }
      }),
    ),
  );
  const readings = results.flat();
  return {
    screens,
    temperatures: readings.flat(),
    incomplete:
      missingDevice ||
      connected.length !== devices.length ||
      readings.some(values => !values.length),
  };
};

const checkTemperature =
  (): AppThunk<Promise<void>> =>
  async (dispatch, getState): Promise<void> => {
    if (isRemoteSession) throw new Error('Only local session');
    const state = getState();
    const { data: screensData } = screenApi.endpoints.getScreens.select()(state);
    const overheatProtection = selectOverheatProtection(state);
    if (!overheatProtection) return;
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
      const readings = await Promise.all(
        groups.map(group => readGroupTemperatures(group, state, dispatch)),
      );
      if (!readings.some(group => group.temperatures.length)) return;

      const health: Health = (await window.config.get('health')) ?? { screens: {} };
      health.screens ??= {};
      const now = Date.now();
      const fresh =
        health.timestamp && now - health.timestamp < 2 * overheatProtection.interval * MINUTE;
      for (const { screens, temperatures, incomplete } of readings) {
        if (!temperatures.length) continue;
        const sorted = temperatures.sort((a, b) => a - b);
        const maximum = sorted[sorted.length - 1];
        const average = calcAverage(sorted);
        const median = calcMedian(sorted);
        const { brightnessFactor = 1 } =
          (screensData && selectScreen(screensData, screens[0])) ?? {};
        for (const id of screens) {
          const previous = health.screens[id];
          // A partial recovery cannot confirm cooling, even if the last full poll has expired.
          health.screens[id] = calculateScreenHealth(
            fresh ? previous : undefined,
            [maximum, average, median],
            minmax(100, desiredBrightness * brightnessFactor),
            overheatProtection,
            incomplete ? previous?.maxBrightness : undefined,
          );
        }
      }
      const existingScreens = new Set(groups.flatMap(group => group.screens));
      for (const id of Object.keys(health.screens)) {
        if (!existingScreens.has(Number(id))) delete health.screens[id];
      }
      health.timestamp = now;
      await window.config.set('health', health);
      void dispatch(updateBrightness());
      debug('screens overheating check completed');
    } finally {
      running = false;
    }
  };

const updateOverheatProtection = (): AppThunk => (dispatch, getState) => {
  const { enabled = false, interval = 0 } = selectOverheatProtection(getState()) ?? {};
  if (!interval || !enabled) {
    window.clearInterval(monitorTimeout);
    debug('overheat protection disabled');
  } else if (currentInterval !== interval) {
    clearInterval(monitorTimeout);
    monitorTimeout = window.setInterval(() => {
      void dispatch(checkTemperature()).catch(error => debug('temperature check failed', error));
    }, interval * MINUTE);
    // dispatch(checkTemperature());
    const next = new Date();
    next.setMinutes(next.getMinutes() + interval);
    debug(`the next overheating check is scheduled for ${next.toLocaleString()}`);
  }
  currentInterval = enabled ? interval : undefined;
};

startAppListening({
  actionCreator: setProtectionProp,
  effect({ payload: [name] }, { dispatch }) {
    if (!isRemoteSession && (name === 'enabled' || name === 'interval')) {
      dispatch(updateOverheatProtection());
    }
  },
});
