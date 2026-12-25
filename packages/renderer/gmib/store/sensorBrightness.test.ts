import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import configSlice, {
  setAutobrightness,
  setLocationProp,
  setNightMode,
  setSpline,
  setSunSpline,
} from './configSlice';
import { BRIGHTNESS_INTERVAL } from './configThunks';
import currentSlice from './currentSlice';
import devicesSlice from './devicesSlice';
import listenerMiddleware from './listenerMiddleware';
import sensorsSlice, {
  calculate,
  changeInterval,
  DEFAULT_INTERVAL,
  pushSensorValue,
  SENSOR_TIMEOUT_MS,
} from './sensorsSlice';
import './sensorThunks';

vi.mock('/@common/remote', () => ({ isRemoteSession: false, version: undefined }));
vi.mock('../api/novastar', () => ({
  default: { endpoints: { getNovastars: { select: () => () => ({}) } } },
}));
vi.mock('../api/screens', () => ({
  default: { endpoints: { getScreens: { select: () => () => ({}) } } },
}));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function createSensorStore() {
  return configureStore({
    reducer: {
      config: configSlice.reducer,
      current: currentSlice.reducer,
      devices: devicesSlice.reducer,
      sensors: sensorsSlice.reducer,
    },
    middleware: getDefault => getDefault().prepend(listenerMiddleware.middleware),
  });
}

const lux = (value: number, address = 'a') =>
  pushSensorValue({ kind: 'illuminance', address, value });

it.each([
  { readings: [10], median: 10 },
  { readings: [10, 21], median: 16 },
  { readings: [10, 1000, 10], median: 10 },
  { readings: [1000, 10, 10], median: 10 },
  { readings: [10, 10, 1000], median: 10 },
  { readings: [2, 100, 10], median: 10 },
  { readings: [1000, 2, 10, 21], median: 16 },
])(
  'uses the numeric median of $readings lux and keeps the raw readings',
  ({ readings, median }) => {
    const store = createSensorStore();
    for (const value of readings) {
      vi.advanceTimersByTime(1000);
      store.dispatch(lux(value));
    }
    const sensor = store.getState().sensors.sensors.illuminance.a;
    expect(sensor.average).toBe(median);
    expect(sensor.current?.[1]).toBe(readings.at(-1));
    expect(sensor.history.map(([, value]) => value)).toEqual(readings.slice(0, -1));
  },
);

it('keeps the existing temperature calculation independent of the illuminance median', () => {
  const store = createSensorStore();
  for (const value of [20, 30, 21]) {
    vi.advanceTimersByTime(1000);
    store.dispatch(pushSensorValue({ kind: 'temperature', address: 'a', value }));
    store.dispatch(lux(value));
  }
  const { illuminance, temperature } = store.getState().sensors.sensors;
  expect(illuminance.a.average).toBe(21);
  expect(temperature.a.average).toBe(30);
});

it('drops older readings before computing the median', () => {
  const store = createSensorStore();
  store.dispatch(lux(1000));
  vi.advanceTimersByTime(1000);
  store.dispatch(lux(10));
  vi.advanceTimersByTime(DEFAULT_INTERVAL * 1000 - 1000);
  store.dispatch(lux(100));
  expect(store.getState().sensors.sensors.illuminance.a.average).toBe(100);
  vi.advanceTimersByTime(1);
  store.dispatch(calculate());
  expect(store.getState().sensors.sensors.illuminance.a.average).toBe(55);
});

it('expires each sensor at the exact deadline even if another channel keeps reporting', () => {
  const store = createSensorStore();
  const sensors = () => store.getState().sensors.sensors;
  store.dispatch(changeInterval(120));
  store.dispatch(lux(1));
  store.dispatch(lux(2));
  vi.advanceTimersByTime(SENSOR_TIMEOUT_MS - 1);
  store.dispatch(pushSensorValue({ kind: 'temperature', address: 'a', value: 20 }));
  store.dispatch(lux(3, 'b'));
  expect(sensors().illuminance.a.current?.[1]).toBe(2);
  vi.advanceTimersByTime(1);
  expect(sensors().illuminance.a.current).toBeUndefined();
  expect(sensors().illuminance.a.average).toBeUndefined();
  expect(sensors().illuminance.b.average).toBe(3);
  expect(sensors().temperature.a.average).toBe(20);
  vi.advanceTimersByTime(SENSOR_TIMEOUT_MS - 1);
  expect(sensors().illuminance.b.current).toBeUndefined();
  expect(sensors().temperature.a.current).toBeUndefined();
});

it.each(['expired reading', 'empty curve'])(
  'uses the time curve with an %s at the brightness tick',
  async scenario => {
    vi.stubGlobal('nibus', { sendConfig: vi.fn() });
    const store = createSensorStore();
    store.dispatch(setLocationProp(['latitude', 40]));
    store.dispatch(setLocationProp(['longitude', -74]));
    store.dispatch(setSunSpline([['time:12:00', 37]]));
    store.dispatch(
      setSpline(
        scenario === 'empty curve'
          ? []
          : [
              [1, 10],
              [100, 90],
            ],
      ),
    );
    store.dispatch(setAutobrightness(true));
    try {
      if (scenario === 'empty curve') vi.advanceTimersByTime(1);
      store.dispatch(lux(100));
      await vi.advanceTimersByTimeAsync(BRIGHTNESS_INTERVAL);
      expect(store.getState().config.brightness).toBe(37);
    } finally {
      store.dispatch(setAutobrightness(false));
    }
  },
);

it('calculates brightness from the median of the most recently reporting sensor', async () => {
  vi.stubGlobal('nibus', { sendConfig: vi.fn() });
  const store = createSensorStore();
  store.dispatch(
    setSpline([
      [10, 10],
      [100, 50],
      [1000, 90],
    ]),
  );
  store.dispatch(setAutobrightness(true));
  try {
    store.dispatch(lux(100));
    vi.advanceTimersByTime(1000);
    store.dispatch(lux(1000));
    vi.advanceTimersByTime(1000);
    store.dispatch(lux(1000, 'b'));
    vi.advanceTimersByTime(1000);
    store.dispatch(lux(10));
    await vi.advanceTimersByTimeAsync(BRIGHTNESS_INTERVAL - 3000);
    expect(store.getState().config.brightness).toBe(50);
  } finally {
    store.dispatch(setAutobrightness(false));
  }
});

it.each([
  ['2026-03-08T22:00:00', 15],
  ['2026-03-08T06:00:00', 60],
  ['2026-11-01T21:59:00', 60],
  ['2026-11-01T05:59:00', 15],
] as const)('uses the local clock for night and solar brightness at %s', async (time, expected) => {
  vi.stubEnv('TZ', 'America/New_York');
  vi.stubGlobal('nibus', { sendConfig: vi.fn() });
  const store = createSensorStore();
  try {
    vi.setSystemTime(new Date(time).getTime() - BRIGHTNESS_INTERVAL);
    store.dispatch(setLocationProp(['latitude', 40]));
    store.dispatch(setLocationProp(['longitude', -74]));
    store.dispatch(setNightMode({ start: '22:00', end: '06:00', brightness: 15 }));
    store.dispatch(setSpline([]));
    store.dispatch(
      setSunSpline([
        ['time:06:00', 60],
        ['time:12:00', 90],
        ['time:21:59', 60],
      ]),
    );
    store.dispatch(setAutobrightness(true));
    await vi.advanceTimersByTimeAsync(BRIGHTNESS_INTERVAL);
    expect(store.getState().config.brightness).toBe(expected);
  } finally {
    store.dispatch(setAutobrightness(false));
    vi.unstubAllEnvs();
  }
});
