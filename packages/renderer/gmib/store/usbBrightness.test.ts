import { configureStore, createAction } from '@reduxjs/toolkit';
import { afterEach, expect, it, vi } from 'vitest';

import type { Novastar } from '/@common/novastar';
import type { Screen } from '/@common/video';
import screenApi from '../api/screens';
import configSlice from './configSlice';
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
