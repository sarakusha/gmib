import { configureStore, createAction } from '@reduxjs/toolkit';
import { afterEach, expect, it, vi } from 'vitest';

import type { Novastar } from '/@common/novastar';
import type { Screen } from '/@common/video';
import screenApi from '../api/screens';
import configSlice, { brightnessDown, brightnessUp, setHidProp } from './configSlice';
import { updateBrightness } from './configThunks';
import currentSlice from './currentSlice';
import devicesSlice from './devicesSlice';
import listenerMiddleware from './listenerMiddleware';

const remote = vi.hoisted(() => ({
  isRemoteSession: false,
  version: undefined as string | undefined,
}));
const request = vi.hoisted(() => vi.fn());
const command = vi.hoisted(() => vi.fn());
vi.mock('/@common/remote', () => remote);
vi.mock('../../common/authBaseQuery', () => ({ default: request }));
vi.mock('../api/novastar', () => ({
  default: {
    endpoints: {
      getNovastars: {
        select: () => (state: { novastarApi: Novastar[] }) => ({ data: state.novastarApi }),
      },
      setBrightness: { initiate: (args: unknown) => () => command(args) },
    },
  },
  selectSerials: (items: Novastar[]) => items.filter(device => device.isSerial),
  selectNovastarIds: () => [],
}));

const serial = (path: string): Novastar => ({
  path,
  isSerial: true,
  connected: true,
  isBusy: false,
});
const a = serial('/COM3');
const b = serial('/USB@2-1');
const connected = createAction<Novastar[]>('usb/connected');
const screen = (id: number, brightness: number, usbControllers?: string[]): Screen => ({
  id,
  name: 'Screen ' + id,
  brightness,
  left: 0,
  top: 0,
  brightnessFactor: 0,
  usbControllers,
});
let cleanup: () => void;
async function setup(screens: Screen[], disableNet = false, version?: string, protect = false) {
  vi.useFakeTimers();
  const config = { ...configSlice.getInitialState(), loading: false, disableNet, version };
  if (protect)
    config.overheatProtection = { ...config.overheatProtection, enabled: true, interval: 1 };
  const store = configureStore({
    reducer: {
      config: configSlice.reducer,
      current: currentSlice.reducer,
      devices: devicesSlice.reducer,
      novastarApi: (state: Novastar[] = [], action) =>
        connected.match(action) ? action.payload : state,
      [screenApi.reducerPath]: screenApi.reducer,
    },
    preloadedState: { config },
    middleware: g => g().prepend(listenerMiddleware.middleware).concat(screenApi.middleware),
  });
  cleanup = () => store.dispatch(screenApi.util.resetApiState());
  request.mockResolvedValueOnce({ data: screens });
  await store.dispatch(screenApi.endpoints.getScreens.initiate()).unwrap();
  request.mockClear();
  const tick = () => vi.advanceTimersByTimeAsync(300);
  const connect = async (...devices: Novastar[]) => {
    store.dispatch(connected(devices));
    await tick();
  };
  const save = (paths: string[] | null) =>
    store.dispatch(screenApi.endpoints.setScreenUsb.initiate({ id: 1, paths })).unwrap();
  const read = () =>
    screenApi.endpoints.getScreens.select()(store.getState()).data!.entities[1].usbControllers;
  return { store, tick, connect, save, read };
}
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(300);
  cleanup?.();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  remote.isRemoteSession = false;
  remote.version = undefined;
});

const tcp = ['192.0.2.1:5200', '192.0.2.2:5200', '192.0.2.3:5200'];
async function setupKnob(level: number, usbControllers?: string[]) {
  vi.stubGlobal('nibus', { sendConfig: vi.fn() });
  const { store, connect } = await setup([
    { ...screen(1, 60, usbControllers), useExternalKnob: true, addresses: tcp },
  ]);
  store.dispatch(setHidProp(['VID', 1]));
  store.dispatch(setHidProp(['PID', 1]));
  store.dispatch(setHidProp(['minBrightness', 0]));
  store.dispatch(setHidProp(['brightness', level]));
  if (usbControllers) await connect(a);
  command.mockClear();
  return store;
}

const levels = (path: string) =>
  command.mock.calls.filter(([arg]) => arg.path === path).map(([arg]) => arg.value);

it('sends every HID step at 30 Hz to three independent TCP screens including zero and the final level', async () => {
  const store = await setupKnob(90);
  const delayed = Promise.withResolvers<void>();
  command.mockReturnValueOnce(delayed.promise);
  for (let i = 0; i < 180; i++) {
    store.dispatch(i < 90 ? brightnessDown() : brightnessUp());
    await vi.advanceTimersByTimeAsync(i % 3 === 2 ? 34 : 33);
  }
  delayed.resolve();
  await vi.advanceTimersByTimeAsync(100);
  for (const path of tcp) {
    expect(levels(path)).toEqual(Array.from({ length: 180 }, (_, i) => Math.abs(i - 89)));
  }
  expect(command.mock.calls.every(([arg]) => arg.screen === -1)).toBe(true);
});

it('keeps the turning point and final level when a USB write blocks during a fast spin', async () => {
  const store = await setupKnob(4, [a.path]);
  const slow = Promise.withResolvers<void>();
  command.mockImplementation(({ path }) => (path === a.path ? slow.promise : undefined));
  store.dispatch(brightnessDown());
  expect(levels(a.path)).toEqual([3]);
  for (let i = 0; i < 6; i++) {
    store.dispatch(i < 3 ? brightnessDown() : brightnessUp());
    await vi.advanceTimersByTimeAsync(5);
  }
  await vi.advanceTimersByTimeAsync(100);
  expect(levels(a.path)).toEqual([3]);
  expect(levels(tcp[0])).toEqual([3, 0, 3]);
  slow.resolve();
  await vi.advanceTimersByTimeAsync(100);
  expect(levels(a.path)).toEqual([3, 0, 3]);
});

it('drops a queued brightness peak when a new overheat limit arrives', async () => {
  const { store, connect } = await setup([screen(1, 50, [a.path])], false, undefined, true);
  let maxBrightness = 100;
  vi.stubGlobal('config', {
    get: async () => ({
      screens: { 1: { aggregations: [90, 90, 90], maxBrightness, timestamp: Date.now() } },
    }),
  });
  await connect(a);
  command.mockClear();
  const send = async (limit: number) => {
    maxBrightness = limit;
    void store.dispatch(updateBrightness());
    await vi.advanceTimersByTimeAsync(1);
  };
  await send(20);
  await send(50);
  await send(45);
  await send(10);
  await vi.advanceTimersByTimeAsync(100);
  expect(levels(a.path)).toEqual([20, 10]);
});

it('keeps the newest thermal limit across late reads and equivalent TCP addresses', async () => {
  const { store } = await setup(
    [
      { ...screen(1, 80), addresses: ['192.0.2.1'] },
      { ...screen(2, 70), addresses: [tcp[0]] },
    ],
    false,
    undefined,
    true,
  );
  const reading = (maxBrightness: number) => ({
    screens: { 1: { aggregations: [90, 90, 90], maxBrightness, timestamp: Date.now() } },
  });
  const slow = Promise.withResolvers<ReturnType<typeof reading>>();
  vi.stubGlobal('config', {
    get: vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValue(reading(10)),
  });
  const first = store.dispatch(updateBrightness(2));
  await store.dispatch(updateBrightness()).unwrap();
  expect(command).toHaveBeenCalledExactlyOnceWith({ path: tcp[0], screen: -1, value: 10 });
  slow.resolve(reading(75));
  await vi.advanceTimersByTimeAsync(100);
  await first.unwrap();
  expect(levels(tcp[0])).toEqual([10, 10]);
});

it('bounds unanswered TCP writes without slowing other controllers and flushes the latest level', async () => {
  const store = await setupKnob(60);
  const stalled = Promise.withResolvers<void>();
  command.mockImplementation(({ path }) => (path === tcp[0] ? stalled.promise : undefined));
  for (let i = 0; i < 50; i++) {
    store.dispatch(brightnessDown());
    await vi.advanceTimersByTimeAsync(35);
  }
  expect(levels(tcp[0])).toHaveLength(30);
  expect(levels(tcp[1])).toHaveLength(50);
  stalled.resolve();
  await vi.advanceTimersByTimeAsync(100);
  expect(levels(tcp[0])).toHaveLength(31);
  expect(levels(tcp[0]).at(-1)).toBe(10);
});

it('discards a delayed USB update when the controller is disconnected', async () => {
  const store = await setupKnob(4, [a.path]);
  store.dispatch(brightnessDown());
  store.dispatch(brightnessDown());
  store.dispatch(connected([]));
  await vi.advanceTimersByTimeAsync(100);
  expect(levels(a.path)).toEqual([3]);
  expect(levels(tcp[0])).toEqual([3, 2]);
});

it('surfaces a rejected command without blocking the next update', async () => {
  const store = await setupKnob(4);
  command.mockResolvedValueOnce({ error: { message: 'No ACK' } });
  await expect(store.dispatch(updateBrightness()).unwrap()).rejects.toMatchObject({
    message: 'No ACK',
  });
  store.dispatch(brightnessUp());
  await vi.advanceTimersByTimeAsync(100);
  expect(levels(tcp[0])).toEqual([4, 5]);
});

it('uses only explicitly bound ports with or without network discovery and reconnects only that port', async () => {
  const { connect } = await setup([screen(1, 20, [a.path]), screen(2, 80, [b.path])]);
  await connect(a, b, serial('/COM5'), serial('other/COM3'), {
    ...serial('/COM6'),
    isSerial: false,
  });
  expect(command).toHaveBeenCalledTimes(2);
  expect(command).toHaveBeenCalledWith({ path: a.path, screen: -1, value: 20 });
  expect(command).toHaveBeenCalledWith({ path: b.path, screen: -1, value: 80 });
  command.mockClear();
  await connect(a, serial('/COM5'));
  await connect({ ...a, isBusy: false }, serial('/COM5'), { ...b, isBusy: true });
  expect(command).not.toHaveBeenCalled();
  await connect(a, b);
  expect(command).toHaveBeenCalledExactlyOnceWith({ path: b.path, screen: -1, value: 80 });
});

it('applies the lowest fresh overheat limit even for a targeted update on another screen', async () => {
  const { connect, store } = await setup(
    [screen(1, 20, [a.path]), screen(2, 80, [a.path, b.path])],
    false,
    undefined,
    true,
  );
  vi.stubGlobal('config', {
    get: vi.fn().mockResolvedValue({
      screens: { 1: { aggregations: [90, 90, 90], maxBrightness: 15, timestamp: Date.now() } },
    }),
  });
  await connect(a, b);
  expect(command).toHaveBeenCalledWith({ path: a.path, screen: -1, value: 15 });
  expect(command).toHaveBeenCalledWith({ path: b.path, screen: -1, value: 80 });
  command.mockClear();
  await store.dispatch(updateBrightness(2));
  expect(command).toHaveBeenCalledTimes(2);
  expect(command).toHaveBeenCalledWith({ path: a.path, screen: -1, value: 15 });
});

it.each([true, false])(
  'keeps the lower value on a shared controller during single-screen edits (automatic=%s)',
  async automatic => {
    const paths = automatic ? undefined : [a.path];
    const { store, connect } = await setup([screen(1, 20, paths), screen(2, 80, paths)], true);
    await connect(a);
    expect(command).toHaveBeenCalledExactlyOnceWith({ path: a.path, screen: -1, value: 20 });
    command.mockClear();
    await store.dispatch(updateBrightness(2));
    expect(command).toHaveBeenCalledExactlyOnceWith({ path: a.path, screen: -1, value: 20 });
  },
);

it('never switches to an unassigned port, even when the last assignment is unchecked', async () => {
  const { connect, save, read, tick } = await setup([screen(1, 20, [a.path]), screen(2, 80)], true);
  await connect(b);
  expect(command).not.toHaveBeenCalled();
  request.mockResolvedValueOnce({ data: { paths: [] } });
  await save([]);
  await connect(a, b);
  expect(command).not.toHaveBeenCalled();
  expect(read()).toEqual([]);
  request.mockResolvedValueOnce({ data: { paths: null } });
  await save(null);
  await tick();
  expect(read()).toBeUndefined();
  expect(command).toHaveBeenCalledTimes(2);
});

it.each([
  { remoteHost: false, version: undefined, allowed: true },
  { remoteHost: true, version: undefined, allowed: false },
  { remoteHost: true, version: '5.8.5', allowed: false },
  { remoteHost: true, version: '5.9.0', allowed: true },
  { remoteHost: true, version: '6.0.1', allowed: true },
])(
  'guards binding requests and brightness commands for $version, remote=$remoteHost',
  async ({ remoteHost, version, allowed }) => {
    remote.isRemoteSession = remoteHost;
    remote.version = version;
    const { save, connect, read, store } = await setup([screen(1, 20, [a.path])]);
    request.mockResolvedValueOnce({ data: { paths: [b.path] } });
    if (allowed) {
      await save([b.path]);
      expect(read()).toEqual([b.path]);
      expect(request.mock.calls[0][0]).toEqual({
        url: 'screen/1/usb',
        method: 'PUT',
        body: { paths: [b.path] },
      });
    } else {
      await expect(save([b.path])).rejects.toMatchObject({ status: 404 });
      expect(request).not.toHaveBeenCalled();
    }
    await connect(a, b);
    command.mockClear();
    await store.dispatch(updateBrightness());
    if (allowed)
      expect(command).toHaveBeenCalledExactlyOnceWith({ path: b.path, screen: -1, value: 20 });
    else expect(command).not.toHaveBeenCalled();
  },
);

it('keeps confirmed bindings on a missing endpoint and omits them from ordinary screen edits', async () => {
  remote.isRemoteSession = true;
  remote.version = '5.9.0';
  const original = screen(1, 20, [a.path]);
  const { save, read, store } = await setup([original]);
  request.mockResolvedValueOnce({ error: { status: 404 } });
  await expect(save([b.path])).rejects.toMatchObject({ status: 404 });
  expect(read()).toEqual([a.path]);
  request.mockResolvedValueOnce({ data: original });
  await store.dispatch(screenApi.endpoints.updateScreen.initiate(original)).unwrap();
  expect(request.mock.calls[1][0].body).not.toHaveProperty('usbControllers');
});
