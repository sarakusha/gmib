import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import configSlice, { setAutobrightness, setSpline } from './configSlice';
import { BRIGHTNESS_INTERVAL } from './configThunks';
import currentSlice from './currentSlice';
import devicesSlice from './devicesSlice';
import listenerMiddleware from './listenerMiddleware';
import sensorsSlice, { calculate, DEFAULT_INTERVAL, pushSensorValue } from './sensorsSlice';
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
