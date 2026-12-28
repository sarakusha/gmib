import 'reflect-metadata';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as Core from '@nibus/core';
import { Devices, getDefaultSession, NmsServiceType } from '@nibus/core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Config, configFromClient } from '/@common/config';
import { Minihost3Selector, type Modules, type TelemetryOpts } from '/@common/helpers';
import { validateConfig } from '/@common/schema';
import devicesSlice, {
  addDevice,
  deviceBusy,
  deviceReady,
  removeDevice,
  updateProps,
} from '/@renderer/store/devicesSlice';
import { enqueueSnackbar, setFlashing, setProgress } from '/@renderer/store/flasherSlice';
import ipcDispatch from '../common/ipcDispatch';
import Minihost3Loader from './Minihost3Loader';
import type * as Nibus from './nibus';

const findDeviceById = vi.hoisted(() => vi.fn());
const warn = vi.hoisted(() => vi.fn());
const send = vi.hoisted(() => vi.fn<(event: string, data: TelemetryOpts) => void>());
const session = vi.hoisted(() => ({
  on: vi.fn(),
  setLogLevel: vi.fn(),
  reloadDevices: vi.fn(),
  getBrightnessHistory: vi.fn(),
  saveConfig: vi.fn(),
}));
const host = vi.hoisted(() => ({
  isRemoteSession: true,
  version: undefined as string | undefined,
  host: 'test',
  port: 9001,
}));
vi.mock('/@common/remote', () => host);
vi.mock('@nibus/core', async importOriginal => ({
  ...(await importOriginal<typeof Core>()),
  findDeviceById,
  getNibusSession: () => session,
}));
vi.mock('electron', () => ({ ipcRenderer: { on: vi.fn(), once: vi.fn(), send } }));
vi.mock('./externalMibs', () => ({ initializeExternalMibs: vi.fn() }));
vi.mock('../common/identify', () => ({}));
vi.mock('../common/initlog', () => ({ default: { warn } }));
vi.mock('../common/ipcDispatch', () => ({ default: vi.fn() }));

let sendConfig: typeof Nibus.sendConfig;
let telemetry: typeof Nibus.telemetry;
let reloadDevice: typeof Nibus.reloadDevice;
let flash: typeof Nibus.flash;
let setDeviceValue: typeof Nibus.setDeviceValue;
let writeToStorage: typeof Nibus.writeToStorage;
beforeAll(async () => {
  vi.stubGlobal('window', { addEventListener: vi.fn() });
  vi.stubGlobal('document', { readyState: 'loading' });
  ({ sendConfig, telemetry, reloadDevice, flash, setDeviceValue, writeToStorage } =
    await import('./nibus'));
});
afterAll(() => vi.unstubAllGlobals());

describe('Minihost firmware', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gmib-flash-'));
  const filename = join(dir, 'module.rbf');
  beforeAll(() => writeFileSync(filename, Buffer.alloc(368011)));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  afterEach(() => {
    vi.mocked(ipcDispatch).mockClear();
    warn.mockClear();
    vi.restoreAllMocks();
  });

  it.each(['download', 'status', 'execute', 'reset'])(
    'reports %s failures, releases flashing and permits a retry with the NiBUS flasher',
    async stage => {
      const device = getDefaultSession().devices.create('1.2.3', 'minihost3');
      try {
        const { id } = device;
        const sendDatagram = vi.fn().mockResolvedValue({ status: 0 });
        Object.assign(device, { connection: { sendDatagram } });
        const download = vi.spyOn(device, 'download').mockResolvedValue();
        const upload = vi.spyOn(device, 'upload').mockResolvedValue(Buffer.alloc(6));
        const execute = vi.spyOn(device, 'execute').mockResolvedValue(undefined);
        const error = new Error('device offline');
        if (stage === 'download') download.mockRejectedValueOnce(error);
        if (stage === 'execute') execute.mockRejectedValueOnce(error);
        if (stage === 'reset') sendDatagram.mockResolvedValueOnce({ status: -5 });
        if (stage === 'status') upload.mockResolvedValueOnce(Buffer.from([0, 0, 0, 16, 0, 0]));
        const result =
          stage === 'reset' ? flash(id, false, undefined, 0) : flash(id, 'rbf', filename, 0);
        await expect(result).rejects.toThrow(
          stage === 'reset' ? 'Не удалось сбросить модуль' : 'Не удалось обновить прошивку',
        );
        expect(warn).toHaveBeenCalled();
        expect(ipcDispatch).toHaveBeenCalledWith(setFlashing(false));
        expect(ipcDispatch).toHaveBeenLastCalledWith(setProgress(0));
        if (stage !== 'execute') expect(execute).not.toHaveBeenCalled();
        const messages = () =>
          vi
            .mocked(ipcDispatch)
            .mock.calls.map(([action]) => action)
            .filter(enqueueSnackbar.match)
            .map(action => action.payload);
        if (stage === 'status') {
          expect(messages()).toEqual([
            expect.objectContaining({
              id,
              filename,
              kind: 'rbf',
              moduleSelect: 0,
              message: 'Модуль (0, 0): Ошибка флэш-памяти',
              options: expect.objectContaining({ variant: 'error', persist: true }),
            }),
          ]);
        }
        vi.mocked(ipcDispatch).mockClear();
        await flash(id, 'rbf', filename, 0x0203);
        expect(execute).toHaveBeenCalledWith('reloadModule');
        expect(messages()).toEqual([
          expect.objectContaining({
            id,
            moduleSelect: 0x0203,
            message: 'Модуль (2, 3) проверен',
            options: expect.objectContaining({ variant: 'success' }),
          }),
        ]);
        expect(ipcDispatch).toHaveBeenCalledWith(setFlashing(false));
      } finally {
        device.release();
      }
    },
  );
});

describe('NiBUS property writes', () => {
  function prepare(mib = 'minihost3') {
    vi.useFakeTimers();
    const device = new Devices().create('1.2.3', mib);
    const sendDatagram = vi.fn().mockResolvedValue({ status: 0 });
    Object.assign(device, { connection: { sendDatagram } });
    findDeviceById.mockReturnValue(device);
    const { id } = device;
    const write = vi.spyOn(device, 'write');
    const read = vi.spyOn(device, 'read').mockResolvedValue({});
    return { device, id, write, read, sendDatagram, set: setDeviceValue(id) };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(ipcDispatch).mockReset();
    warn.mockClear();
    vi.restoreAllMocks();
  });

  it('coalesces edits across callers and waits for the actual reply without draining unrelated selectors', async () => {
    const { device, id, write, sendDatagram, set } = prepare();
    const gate = Promise.withResolvers<{ status: number }>();
    sendDatagram.mockReturnValueOnce(gate.promise);
    device.moduleSelect = 0x0203;
    const done = vi.fn();
    const writes = Promise.all([
      set('hres', 48),
      setDeviceValue(id)('hres', 64),
      set('vres', 32),
    ]).then(done);
    await vi.advanceTimersByTimeAsync(399);
    expect(write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(write).toHaveBeenCalledExactlyOnceWith(device.getId('hres'), device.getId('vres'));
    expect(device.hres).toBe(64);
    expect(done).not.toHaveBeenCalled();
    gate.resolve({ status: 0 });
    await writes;
    expect(device.isDirty('moduleSelect')).toBe(true);
    expect(sendDatagram).toHaveBeenCalledTimes(2);
    await set('hres', 64);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('sends brightness immediately and keeps the original debounce deadline for other edits', async () => {
    const { device, id, write, set } = prepare();
    const edit = set('hres', 64);
    await vi.advanceTimersByTimeAsync(200);
    const brightness = Promise.all([set('brightness', 50), setDeviceValue(id)('brightness', 60)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledExactlyOnceWith(device.getId('brightness'));
    expect(device.brightness).toBe(60);
    await brightness;
    await vi.advanceTimersByTimeAsync(199);
    expect(write).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await edit;
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith(device.getId('hres'));
  });

  it('keeps only the latest brightness while waiting for the device reply', async () => {
    const { device, write, sendDatagram, set } = prepare();
    const gate = Promise.withResolvers<{ status: number }>();
    sendDatagram.mockReturnValueOnce(gate.promise);
    const first = set('brightness', 40);
    await vi.advanceTimersByTimeAsync(0);
    const next = set('brightness', 55);
    await vi.advanceTimersByTimeAsync(34);
    const latest = set('brightness', 75);
    await vi.advanceTimersByTimeAsync(34);
    expect(write).toHaveBeenCalledExactlyOnceWith(device.getId('brightness'));
    gate.resolve({ status: 0 });
    await Promise.all([first, next, latest]);
    expect(write).toHaveBeenCalledTimes(2);
    expect(device.brightness).toBe(75);
  });

  it('waits for readback, rejects only the failed register and keeps the next edit', async () => {
    const { device, write, read, sendDatagram, set } = prepare();
    const gate = Promise.withResolvers<void>();
    sendDatagram.mockResolvedValueOnce({ status: -5 });
    read.mockImplementationOnce(async () => {
      await gate.promise;
      device.setRawValue('brightness', 20, false);
      return {};
    });
    const first = Promise.allSettled([set('brightness', 50), set('hres', 64)]);
    const done = vi.fn();
    void first.then(done);
    await vi.advanceTimersByTimeAsync(400);
    expect(read).toHaveBeenCalledExactlyOnceWith(device.getId('brightness'));
    const next = set('brightness', 75);
    await vi.advanceTimersByTimeAsync(500);
    expect(done).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(1);
    gate.resolve();
    expect(await first).toMatchObject([
      { status: 'rejected', reason: new Error('Не удалось записать свойство') },
      { status: 'fulfilled' },
    ]);
    await next;
    expect(write).toHaveBeenCalledTimes(3);
    expect(device.brightness).toBe(75);
    const publications = vi
      .mocked(ipcDispatch)
      .mock.calls.map(([action]) => action)
      .filter(updateProps.match);
    expect(publications.map(({ payload }) => Object.keys(payload[1]))).toEqual([
      ['hres'],
      ['brightness'],
    ]);
    expect(warn).toHaveBeenCalled();
  });

  it('handles transport and readback exceptions and retries the same value', async () => {
    const { write, read, set } = prepare();
    write.mockRejectedValueOnce(new Error('offline'));
    read.mockRejectedValueOnce(new Error('timeout'));
    const failed = expect(set('brightness', 40)).rejects.toThrow('Не удалось записать свойство');
    await vi.advanceTimersByTimeAsync(400);
    await failed;
    const retry = set('brightness', 40);
    await vi.advanceTimersByTimeAsync(400);
    await retry;
    expect(write).toHaveBeenCalledTimes(2);
    await expect(set('unrecognized', 12)).rejects.toThrow();
  });

  it.each(['device', 'connection', 'closed'])(
    'does not send a delayed command after loss of the %s',
    async loss => {
      const { device, write, set } = prepare();
      const failed = expect(set('brightness', 40)).rejects.toThrow('Не удалось записать свойство');
      if (loss === 'device') findDeviceById.mockReturnValue(undefined);
      if (loss === 'connection') Object.assign(device, { connection: { sendDatagram: vi.fn() } });
      if (loss === 'closed') Object.assign(device.connection!, { isClosed: true });
      await vi.advanceTimersByTimeAsync(400);
      await failed;
      expect(write).not.toHaveBeenCalled();
    },
  );

  it('flushes before saving to Minihost 4 storage and checks the save acknowledgement', async () => {
    const { id, device, set, sendDatagram, write } = prepare('minihost4');
    const gate = Promise.withResolvers<{ status: number }>();
    sendDatagram.mockReturnValueOnce(gate.promise);
    const execute = vi.spyOn(device, 'execute');
    const edit = Promise.all([set('brightness', 60), set('hres', 64)]);
    const save = writeToStorage(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(sendDatagram).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
    gate.resolve({ status: 0 });
    await edit;
    expect(await save).toBe(true);
    expect(write.mock.calls).toEqual([[device.getId('brightness')], [device.getId('hres')]]);
    expect(execute).toHaveBeenCalledExactlyOnceWith('save_mibs');
    sendDatagram.mockResolvedValueOnce({ status: -5 }).mockResolvedValueOnce(undefined);
    expect(await writeToStorage(id)).toBe(false);
    expect(await writeToStorage(id)).toBe(false);
  });

  it('skips saving when an outstanding edit fails', async () => {
    const { id, device, set, sendDatagram } = prepare('minihost4');
    const execute = vi.spyOn(device, 'execute');
    sendDatagram.mockRejectedValueOnce(new Error('offline'));
    const results = await Promise.allSettled([set('brightness', 60), writeToStorage(id)]);
    expect(results.map(r => r.status)).toEqual(['rejected', 'rejected']);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('NiBUS property refresh', () => {
  const address = '1.2.3';
  const message = 'Не удалось обновить свойства';

  function setup(publishError?: Error) {
    const mib = 'minihost3';
    const device = new Devices().create(address, mib);
    const { id } = device;
    const sendDatagram = vi.fn().mockRejectedValue(new Error('transport failed'));
    Object.assign(device, { connection: { sendDatagram } });
    findDeviceById.mockReturnValue(device);
    let state = devicesSlice.reducer(
      undefined,
      addDevice({
        id,
        address,
        mib,
        isBusy: 0,
        connected: true,
        isEmptyAddress: false,
        props: {},
      }),
    );
    let failure = publishError;
    vi.mocked(ipcDispatch).mockImplementation(action => {
      if (failure && updateProps.match(action)) {
        const error = failure;
        failure = undefined;
        throw error;
      }
      state = devicesSlice.reducer(state, action);
      return action;
    });
    return { id, device, sendDatagram, current: () => state.entities[id] };
  }

  afterEach(() => {
    vi.mocked(ipcDispatch).mockReset();
    warn.mockClear();
    vi.restoreAllMocks();
  });

  it.each(['read', 'conversion', 'publication'])(
    'releases its own busy count and permits retry after a %s exception',
    async stage => {
      const error = new Error(`${stage} failed`);
      const { id, device, current } = setup(stage === 'publication' ? error : undefined);
      const read = vi.spyOn(device, 'read').mockResolvedValue({});
      if (stage === 'read') read.mockRejectedValueOnce(error);
      if (stage === 'conversion') {
        vi.spyOn(device, 'getName').mockImplementationOnce(() => {
          throw error;
        });
      }
      ipcDispatch(deviceBusy(id));

      await expect(reloadDevice(id)).rejects.toBe(error);
      expect(current()).toMatchObject({ isBusy: 1, error: message, props: {} });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(address), error.message);

      device.setRawValue('hres', 64, false);
      await reloadDevice(id);
      expect(current().isBusy).toBe(1);
      expect(current().error).toBeUndefined();
      expect(current().props.hres).toMatchObject({ status: 'succeeded', value: 64 });
      ipcDispatch(deviceReady(id));
      expect(current().isBusy).toBe(0);
    },
  );

  it('balances overlapping refreshes when both callers share a failed read', async () => {
    const { id, device, current } = setup();
    const error = new Error('shared read failed');
    vi.spyOn(device, 'read').mockReturnValue(Promise.reject(error));
    const first = reloadDevice(id);
    const second = reloadDevice(id);
    expect(current().isBusy).toBe(2);
    await Promise.all([expect(first).rejects.toBe(error), expect(second).rejects.toBe(error)]);
    expect(current()).toMatchObject({ isBusy: 0, error: message });
  });

  it('shows a total transport failure and restores per-property results on partial recovery', async () => {
    const { id, device, current, sendDatagram } = setup();
    // Real readAll resolves even if every batch failed.
    await reloadDevice(id);
    expect(sendDatagram).toHaveBeenCalled();
    expect(current()).toMatchObject({ isBusy: 0, error: message });
    expect(current().props.vres).toMatchObject({ status: 'failed', error: 'transport failed' });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(address),
      expect.stringContaining('transport failed'),
    );

    vi.spyOn(device, 'read').mockResolvedValue({});
    device.setRawValue('hres', 64, false);
    await reloadDevice(id);
    expect(current().error).toBeUndefined();
    expect(current().props.hres).toMatchObject({ status: 'succeeded', value: 64 });
    expect(current().props.vres.status).toBe('failed');
    expect(current().isBusy).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('leaves disconnected and missing devices out of the busy cycle', async () => {
    const { id, device, sendDatagram } = setup();
    device.connection = undefined;
    await reloadDevice(id);
    expect(ipcDispatch).not.toHaveBeenCalled();
    findDeviceById.mockReturnValue(undefined);
    await reloadDevice(id);
    expect(ipcDispatch).toHaveBeenCalledExactlyOnceWith(removeDevice(id));
    expect(sendDatagram).not.toHaveBeenCalled();
  });
});

describe('Minihost telemetry', () => {
  const id = '1.2.3' as Core.DeviceId;
  const options = { xMax: 0, yMax: 0, selectors: [Minihost3Selector.Temperature] };
  const reading = (value: number, mib = 'minihost3') => {
    const data = Buffer.alloc(mib === 'minihost_v2.06b' ? 4 : 6);
    data[2] = value;
    return data;
  };
  function device(mib = 'minihost3', remote = false, address: string = id) {
    host.isRemoteSession = remote;
    const controller = new Devices().create(address, mib);
    // Keep the real NiBUS setters, dirty flags and signed write results.
    const sendDatagram = vi
      .fn<(datagram: Core.NmsDatagram) => Promise<{ status: number }>>()
      .mockResolvedValue({ status: 0 });
    Object.assign(controller, { connection: { sendDatagram } });
    const upload = vi.spyOn(controller, 'upload').mockResolvedValue(reading(40, mib));
    findDeviceById.mockReturnValue(controller);
    return { controller, sendDatagram, upload, poll: telemetry(id) };
  }

  afterEach(() => {
    telemetry.cache.delete(id);
    send.mockClear();
    warn.mockClear();
    vi.restoreAllMocks();
    host.isRemoteSession = true;
  });

  it('uses all Minihost 3 selectors only when the selection is omitted', async () => {
    const { upload, poll } = device();
    const range = { xMax: 0, yMax: 0 };
    await poll.start({ ...range, selectors: [] });
    expect(upload).not.toHaveBeenCalled();
    await poll.start(options);
    expect(upload).toHaveBeenCalledTimes(1);
    upload.mockClear();
    const modules = await poll.start(range);
    expect(upload).toHaveBeenCalledTimes(7);
    expect(modules[0].info).toMatchObject({ t: 20, v1: 40, v2: 40, MCU: '0.40' });
  });

  it.each([false, true])(
    'rejects direct Minihost 2.06 polls before I/O (remote %s)',
    async remote => {
      host.isRemoteSession = remote;
      const controller = new Devices().create(id, 'minihost_v2.06');
      findDeviceById.mockReturnValue(controller);
      const getRawValue = vi.spyOn(controller, 'getRawValue');
      const drain = vi.spyOn(controller, 'drain');
      const write = vi.spyOn(controller, 'write');
      const upload = vi.spyOn(controller, 'upload');
      const update = vi.fn();
      vi.mocked(ipcDispatch).mockClear();
      const poll = telemetry(id);
      await expect(poll.start(options, update)).rejects.toThrow('Опрос модулей не поддерживается');
      expect(getRawValue).not.toHaveBeenCalled();
      expect(drain).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(upload).not.toHaveBeenCalled();
      expect(ipcDispatch).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each(['minihost_v2.06b', 'minihost3'])(
    'uses numeric %s dimensions for temperature polls and respects manual coordinates',
    async mib => {
      const { controller, upload, poll } = device(mib);
      Object.assign(controller, { hres: 64, vres: 32, moduleHres: 32, moduleVres: 32 });
      const selectors = [Minihost3Selector.Temperature];
      const modules = await poll.start({ selectors });
      expect(upload).toHaveBeenCalledTimes(2);
      expect(modules.map(({ x, y }) => [x, y])).toEqual([
        [0, 0],
        [1, 0],
      ]);
      expect(send).toHaveBeenCalledTimes(2);

      // Re-read the current device limits on each poll, including wider controllers.
      controller.hres = 960;
      controller.vres = 97;
      controller.setRawValue('maxModulesH', 32, false);
      controller.setRawValue('maxModulesV', 2, false);
      upload.mockClear();
      const wide = await poll.start({ selectors });
      expect(upload).toHaveBeenCalledTimes(60);
      expect(wide).toContainEqual(expect.objectContaining({ x: 29, y: 1 }));

      controller.hres = 32;
      controller.vres = 1280;
      controller.setRawValue('maxModulesV', 40, false);
      upload.mockClear();
      const tall = await poll.start({ selectors });
      expect(upload).toHaveBeenCalledTimes(40);
      expect(tall).toContainEqual(expect.objectContaining({ x: 0, y: 39 }));

      upload.mockClear();
      const manual = await poll.start({ selectors, xMin: 31, xMax: 31, yMin: 0, yMax: 0 });
      expect(upload).toHaveBeenCalledTimes(1);
      expect(manual).toMatchObject([{ x: 31, y: 0 }]);
    },
  );

  it.each([
    ['minihost_v2.06b', 'epcsV', 40],
    ['minihost3', 'moduleSelect', 20],
  ] as const)('skips only the unconfirmed row on %s', async (mib, property, t) => {
    const { controller, sendDatagram, upload, poll } = device(mib);
    const coordinate = controller.getId(property);
    sendDatagram.mockImplementation(datagram => {
      const failed = datagram.id === coordinate && controller.getRawValue(coordinate) === 1;
      return Promise.resolve({ status: failed ? 1 : 0 });
    });
    const rows: Modules = [];
    const result = await poll.start({ ...options, yMax: 2 }, module => rows.push(module));
    expect(upload).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(rows.length);
    expect(result).toEqual(expect.arrayContaining(rows));
    expect(rows.map(row => row.y)).toEqual([0, 1, 2]);
    expect(rows).toContainEqual({ x: 0, y: 1, error: 'Не удалось выбрать модуль' });
    expect(
      send.mock.calls.map(([, data]) => [data.y, data.temperature]).sort(([a], [b]) => a - b),
    ).toEqual([
      [0, t],
      [2, t],
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0].join(' ')).toContain(property);
  });

  it('only writes dirty Minihost 2.06b coordinates and retries failed ones', async () => {
    const { controller, sendDatagram, upload, poll } = device('minihost_v2.06b');
    controller.hres = 64;
    sendDatagram.mockRejectedValueOnce(new Error('send failed'));
    await expect(poll.start(options)).resolves.toEqual([
      { x: 0, y: 0, error: 'Не удалось выбрать модуль' },
    ]);
    expect(upload).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(warn.mock.calls[0].join(' ')).toContain('send failed');
    await poll.start(options);
    await poll.start(options);
    expect(sendDatagram.mock.calls.map(([packet]) => controller.getName(packet.id))).toEqual([
      'epcsH',
      'epcsV',
      'epcsH',
    ]);
    expect(controller.isDirty('hres')).toBe(true);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it('discards earlier values if the next Minihost 3 selector fails', async () => {
    const { controller, sendDatagram, upload, poll } = device();
    const { Temperature, Voltage1, Voltage2 } = Minihost3Selector;
    const selector = controller.getId('selector');
    sendDatagram.mockImplementation(datagram => {
      const failed = datagram.id === selector && controller.getRawValue(selector) === Voltage1;
      return Promise.resolve({ status: failed ? 1 : 0 });
    });
    const modules = await poll.start({ ...options, selectors: [Temperature, Voltage1, Voltage2] });
    expect(modules).toEqual([{ x: 0, y: 0, error: 'Не удалось выбрать параметр' }]);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`${id} (0, 0), selector=${Voltage1}`),
    );
  });

  it.each(['minihost_v2.06b', 'minihost3'])(
    'does not read MODUL after missing confirmation or rejected writes on %s',
    async mib => {
      const { controller, upload, poll } = device(mib);
      vi.spyOn(controller, 'write')
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error('disconnected'));
      for (let i = 0; i < 2; i += 1) {
        await expect(poll.start(options)).resolves.toEqual([
          { x: 0, y: 0, error: 'Не удалось выбрать модуль' },
        ]);
      }
      expect(upload).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(warn.mock.calls[1].join(' ')).toContain('disconnected');
    },
  );

  it.each([
    ['minihost_v2.06b', Buffer.from([1, 2, 40, 128]), 40.5],
    ['minihost3', Buffer.from([1, 2, 255, 1, 0, 0]), -0.5],
  ] as const)(
    'checks the assembled MODUL response and skips only the truncated row on %s',
    async (mib, full, t) => {
      const { sendDatagram, upload, poll } = device(mib);
      // Let NiBUS assemble a split reply, an interrupted reply and a complete reply.
      upload.mockRestore();
      const head = full.subarray(0, 3);
      const parts = [head, full.subarray(3), head, Buffer.alloc(0), full];
      sendDatagram.mockImplementation(({ service }) => {
        if (service === NmsServiceType.RequestDomainUpload) {
          return Promise.resolve({ status: 0, id: 1, value: full.length });
        }
        if (service === NmsServiceType.UploadSegment) {
          return Promise.resolve({ status: 0, value: { data: parts.shift() } });
        }
        return Promise.resolve({ status: 0 });
      });
      const modules = await poll.start({ ...options, yMax: 2 });
      expect(parts).toHaveLength(0);
      expect(modules).toContainEqual({ x: 0, y: 1, error: 'Неполный ответ модуля' });
      expect(
        send.mock.calls.map(([, data]) => [data.y, data.temperature]).sort(([a], [b]) => a - b),
      ).toEqual([
        [0, t],
        [2, t],
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`${id} (0, 1)`));
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`получено 3, ожидалось ${full.length}`),
      );
    },
  );

  it.each([
    ['minihost_v2.06b', 4],
    ['minihost3', 6],
  ] as const)('rejects all short and oversized MODUL responses on %s', async (mib, size) => {
    const { upload, poll } = device(mib);
    for (let length = 0; length <= size + 1; length += 1) {
      if (length === size) continue;
      upload.mockResolvedValueOnce(Buffer.alloc(length));
      const error = length < size ? 'Неполный ответ модуля' : 'Неверная длина ответа модуля';
      await expect(poll.start(options)).resolves.toEqual([{ x: 0, y: 0, error }]);
      expect(upload).toHaveBeenLastCalledWith('MODUL', 0, size);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it.each([Minihost3Selector.Voltage1, Minihost3Selector.Version, Minihost3Selector.RedVertex])(
    'discards the entire Minihost 3 module if selector %i returns too few bytes',
    async selector => {
      const { upload, poll } = device();
      upload.mockResolvedValueOnce(reading(80)).mockResolvedValueOnce(Buffer.from([1, 2]));
      const selectors = [Minihost3Selector.Temperature, selector, Minihost3Selector.Voltage2];
      await expect(poll.start({ ...options, selectors })).resolves.toEqual([
        { x: 0, y: 0, error: 'Неполный ответ модуля' },
      ]);
      expect(upload).toHaveBeenCalledTimes(2);
      expect(send).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`selector=${selector}`));
    },
  );

  it('forwards only finite module temperatures to local history, including zero', async () => {
    const { poll } = device();
    const values = [NaN, Infinity, -Infinity, undefined, 0, -0.5];
    vi.spyOn(Minihost3Loader.prototype, 'getInfo').mockImplementation(x =>
      Promise.resolve({ t: values[x] }),
    );
    await poll.start({ ...options, xMax: values.length - 1 });
    expect(send.mock.calls.map(([, data]) => [data.x, data.temperature])).toEqual([
      [4, 0],
      [5, -0.5],
    ]);
  });

  it('reserves one timestamp per poll and address even in the same millisecond', async () => {
    const now = 1_800_000_000_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const address = '1.2.4';
    const { upload, poll } = device('minihost3', false, address);
    upload.mockResolvedValue(reading(81));
    await poll.start({ ...options, xMax: 1 });
    await poll.start(options);
    telemetry.cache.delete(id);
    const other = device('minihost3', false, '1.2.5');
    other.upload.mockResolvedValue(reading(90));
    await other.poll.start(options);
    telemetry.cache.delete(id);
    const reconnected = device('minihost3', false, address);
    reconnected.upload.mockResolvedValue(reading(82));
    clock.mockReturnValue(now + 1);
    await reconnected.poll.start(options);
    clock.mockReturnValue(now + 50);
    await reconnected.poll.start(options);
    expect(send.mock.calls.map(([, data]) => [data.address, data.x, data.timestamp])).toEqual([
      [address, 0, now],
      [address, 1, now],
      [address, 0, now + 1],
      ['1.2.5', 0, now],
      [address, 0, now + 2],
      [address, 0, now + 50],
    ]);
  });

  it.each([
    ['minihost3', false, 0, 2.5],
    ['minihost_v2.06b', false, 1, 5],
    ['minihost3', true, 0, 2.5],
  ] as const)(
    'isolates overlapping %s polls (remote %s)',
    async (mib, remote, firstX, temperature) => {
      const { upload, poll } = device(mib, remote);
      const pending = Promise.withResolvers<Buffer>();
      const started = Promise.withResolvers<void>();
      upload
        .mockImplementationOnce(() => {
          started.resolve();
          return pending.promise;
        })
        .mockResolvedValueOnce(reading(5, mib));
      const first = poll.start({ ...options, xMin: firstX, xMax: firstX });
      await started.promise;
      const rows: Modules = [];
      const second = poll.start(options, module => rows.push(module));
      pending.resolve(reading(2, mib));
      const results = await Promise.all([first, second]);
      expect(rows).toMatchObject([{ x: 0, y: 0, info: { t: temperature } }]);
      expect(results).toEqual([[], rows]);
      if (remote) {
        expect(send).not.toHaveBeenCalled();
      } else {
        expect(send).toHaveBeenCalledExactlyOnceWith('addTelemetry', {
          address: id,
          x: 0,
          y: 0,
          temperature,
          timestamp: expect.any(Number),
        });
      }
    },
  );

  it('shows a completed module immediately but never saves an interrupted column', async () => {
    const { upload, poll } = device();
    const pending = Promise.withResolvers<Buffer>();
    const started = Promise.withResolvers<void>();
    upload.mockResolvedValueOnce(reading(80)).mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    });
    const update = vi.fn();
    const result = poll.start({ ...options, yMax: 1 }, update);
    await started.promise;
    expect(update).toHaveBeenCalledExactlyOnceWith({ x: 0, y: 0, info: { t: 40 } });
    expect(send).not.toHaveBeenCalled();
    const canceled = poll.cancel();
    pending.resolve(reading(90));
    await canceled;
    expect(await result).toEqual([]);
    expect(update).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it('reports the skipped rows on NiBUS failure and continues with the next column', async () => {
    class NibusError extends Error {}
    const { upload, poll } = device();
    upload.mockRejectedValueOnce(new NibusError('Нет ответа'));
    const rows: Modules = [];
    const result = await poll.start({ ...options, xMax: 1, yMax: 2 }, module => rows.push(module));
    expect(upload).toHaveBeenCalledTimes(4);
    expect(rows.slice(0, 3)).toEqual([0, 1, 2].map(y => ({ x: 0, y, error: 'Нет ответа' })));
    expect(rows.slice(3).map(row => row.x)).toEqual([1, 1, 1]);
    expect(result).toHaveLength(6);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('keeps published columns but returns no readings to protection after cancellation', async () => {
    const { upload, poll } = device();
    const pending = Promise.withResolvers<Buffer>();
    const started = Promise.withResolvers<void>();
    upload.mockResolvedValueOnce(reading(80)).mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    });
    const update = vi.fn();
    const result = poll.start({ ...options, xMax: 1 }, update);
    await started.promise;
    const canceled = poll.cancel();
    pending.resolve(reading(90));
    await canceled;
    expect(update).toHaveBeenCalledExactlyOnceWith({ x: 0, y: 0, info: { t: 40 } });
    expect(send).toHaveBeenCalledExactlyOnceWith(
      'addTelemetry',
      expect.objectContaining({
        x: 0,
        temperature: 40,
      }),
    );
    expect(await result).toEqual([]);
  });
});

describe('NovaStar master priority in NiBUS configuration', () => {
  it.each([
    [true, undefined, false],
    [true, 'unknown', false],
    [true, '5.8.1', false],
    [true, '5.8.2', true],
    [true, '5.9.0', true],
    [false, undefined, true],
  ])(
    'checks the actual host (remote %s, version %s) before saving a full config',
    (remote, version, supported) => {
      host.isRemoteSession = remote;
      host.version = version;
      session.saveConfig.mockClear();
      const config = { version: '5.9.0', brightness: 49, disableNet: false };
      const state = { ...config, loading: false, novastarMasterPriority: 81 };
      sendConfig(state);
      sendConfig.flush();
      expect(session.saveConfig).toHaveBeenCalledExactlyOnceWith(
        supported ? { ...config, novastarMasterPriority: 81 } : config,
      );
      expect(state.novastarMasterPriority).toBe(81);
    },
  );

  it('keeps the priority when a legacy client edits brightness but accepts an explicit zero', () => {
    const saved = { brightness: 50, novastarMasterPriority: 100 } as Config;
    const legacy = { brightness: 25 } as Config;
    expect(configFromClient(saved, legacy)).toEqual({
      brightness: 25,
      novastarMasterPriority: 100,
    });
    expect(
      configFromClient(saved, { ...legacy, novastarMasterPriority: 0 }).novastarMasterPriority,
    ).toBe(0);
  });

  it('accepts only integer priorities from 0 to 100 and keeps older configurations valid', () => {
    expect(validateConfig({})).toBe(true);
    for (const novastarMasterPriority of [0, 1, 100]) {
      expect(validateConfig({ novastarMasterPriority })).toBe(true);
    }
    for (const novastarMasterPriority of [-1, 4.5, 101, '42', null]) {
      expect(validateConfig({ novastarMasterPriority })).toBe(false);
    }
  });
});
