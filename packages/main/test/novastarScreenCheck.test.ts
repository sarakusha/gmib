import { EventEmitter, once } from 'node:events';
import { TestModeEnum } from '@novastar/native/TestMode';
import type { Request, Response as ExpressResponse } from 'express';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { NovastarSelector } from '/@common/helpers';
import master from '../src/MasterBrowser';
import api from '../src/novastarScreenCheckApi';
import { invalidateScreenCheck, supportsScreenCheck } from '../src/novastarScreenCheck';

vi.mock('../src/classicTopology', () => ({
  readClassicTopology: async (controller: { readStoredTopology(): Promise<void> }) => {
    await controller.readStoredTopology();
    return { revision: 'layout' };
  },
}));
vi.mock('../src/screen', () => ({}));
vi.mock('../src/localConfig', () => ({ default: { get: vi.fn(), set: vi.fn() } }));
vi.mock('../src/licenseState', () => ({ hasLicenseCapability: () => true }));

const device = { path: '/USB@0-1.2', connectionId: 'local' };
const target = { sender: 0, port: 0, receivingCard: 0 };
const absent = { ...target, receivingCard: 1 };
const position = { ...target, row: 1, column: 0, top: 192, left: 0, width: 768, height: 192 };
const response = (address: typeof target) =>
  address.receivingCard === 1
    ? { target: address, status: { outcome: 'timeout' } }
    : {
        target: address,
        status: { outcome: 'ok', value: { temperature: 30 } },
        bitErrors: { outcome: 'ok', value: 4 },
      };
const makeController = () => ({
  isSerial: true,
  configurationId: device.connectionId,
  configurationBusy: false,
  get isBusy() {
    return this.configurationBusy;
  },
  session: { connection: { isConnected: true } },
  screens: [{}],
  readStoredTopology: vi.fn(async () => {}),
  getScreenCabinets: vi.fn(() => [position, { ...position, ...absent, top: 0, row: 0 }]),
  diagnoseScreen: vi.fn(async () => ({
    senders: [
      { sender: 0, controller: { outcome: 'ok', value: { modelId: 4359 } }, receivingCards: [] },
    ],
  })),
  diagnoseReceivingCard: vi.fn(
    async (address: typeof target, _options: { model: boolean; bitErrors: boolean }) =>
      response(address),
  ),
  GetScreenAllPort: vi.fn(() => [
    { SenderIndex: 0, PortIndex: 0, ScanIndex: 1 },
    { SenderIndex: 0, PortIndex: 0, ScanIndex: 0 },
  ]),
  ReadReceivingCardFPGARemarks: vi.fn(async function* () {
    yield null;
    yield 'FPGA-X1';
  }),
  ReadReceivingCardMCURemarks: vi.fn(async function* () {
    yield null;
    yield 'MCU-X1';
  }),
  identifyCabinet: vi.fn(),
  runCabinetTest: vi.fn(),
  runCabinetGroupTest: vi.fn(),
});
let controller: ReturnType<typeof makeController>;
const devices: Map<string, unknown> = master['novastarControls'];
beforeEach(() => {
  controller = makeController();
  devices.set(device.path, controller);
});
afterAll(() => devices.delete(device.path));

// Drive the real router and controller lock in-process, without opening a listening socket.
function post(
  action: string,
  body: object = {},
  auth = 'local',
  signal?: AbortSignal,
  frames?: unknown[],
) {
  return new Promise<Response>((resolve, reject) => {
    const req = {
      headers: frames ? { accept: 'application/x-ndjson' } : {},
      method: 'POST',
      url: '/' + action,
      body: { ...device, ...body },
    };
    const res = Object.assign(new EventEmitter(), {
      locals: { authorization: { kind: auth } },
      statusCode: 200,
      headersSent: false,
      type: vi.fn(),
      write(line: string) {
        this.headersSent = true;
        frames!.push(JSON.parse(line));
      },
      end() {
        resolve(new Response());
      },
      destroyed: false,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      sendStatus(status: number) {
        resolve(new Response(null, { status }));
      },
      json(value: unknown) {
        resolve(Response.json(value, { status: this.statusCode }));
      },
    });
    signal?.addEventListener('abort', () => {
      res.destroyed = true;
      res.emit('close');
      reject(signal.reason);
    });
    api(req as Request, res as unknown as ExpressResponse, reject);
  });
}
async function scan() {
  const res = await post('scan');
  expect(res.status).toBe(200);
  return res.json();
}
const test = { card: '0/0/0', operationId: 'op1', pattern: 'rgb' };

it('reads models on demand and keeps them through a counter reset, but not a layout change or reconnect', async () => {
  const selectors = [NovastarSelector.Model];
  const probe = {
    outcome: 'ok',
    value: { modelId: 0x4106, hardwareId: { outcome: 'ok', value: 0 } },
  };
  controller.diagnoseReceivingCard.mockImplementation(async (address, { model }) => ({
    ...response(address),
    ...(model && { model: probe }),
  }));
  const read = async () => {
    const result = await post('scan', { selectors, connectionId: controller.configurationId });
    expect(result.status).toBe(200);
    return (await result.json()).screens[0][0];
  };
  const enabled = () =>
    controller.diagnoseReceivingCard.mock.calls.filter(
      ([address, opts]) => address.receivingCard === 0 && opts.model,
    ).length;
  expect((await scan()).screens[0][0]).not.toHaveProperty('modelId');
  expect(enabled()).toBe(0);
  expect(await read()).toMatchObject({ modelId: 0x4106, hardwareId: 0 });
  invalidateScreenCheck(controller);
  expect(await read()).toMatchObject({ modelId: 0x4106, hardwareId: 0 });
  expect(enabled()).toBe(1);
  expect((await scan()).screens[0][0]).not.toHaveProperty('modelId');
  controller.getScreenCabinets.mockReturnValue([{ ...position, left: 112 }]);
  await read();
  expect(enabled()).toBe(2);
  controller.configurationId = 'new-connection';
  await read();
  expect(enabled()).toBe(3);
});

it('retries only missing models without repeating the status read', async () => {
  let retry = false;
  controller.diagnoseReceivingCard.mockImplementation(async (address, { model }) => ({
    ...response(target),
    target: address,
    ...(model && {
      model:
        address.receivingCard && !retry
          ? { outcome: 'timeout' }
          : { outcome: 'ok', value: { modelId: address.receivingCard ? 0x4802 : 0x4508 } },
    }),
  }));
  const read = async () =>
    (await (await post('scan', { selectors: [NovastarSelector.Model] })).json()).screens[0];
  const first = await read();
  expect(first[0].modelId).toBe(0x4508);
  expect(first[1]).not.toHaveProperty('modelId');
  retry = true;
  const second = await read();
  expect(second[1]).toMatchObject({ modelId: 0x4802, status: { temperature: 30 } });
  expect((await read())[1].modelId).toBe(0x4802);
  expect(controller.diagnoseReceivingCard.mock.calls.map(([, opts]) => opts.model)).toEqual([
    true,
    true,
    false,
    true,
    false,
    false,
  ]);
  controller.diagnoseReceivingCard.mockImplementation(async address => response(address));
  expect((await read())[1]).not.toHaveProperty('modelId');
});

it('probes in cable order, preserving reversed grid positions and shared targets', async () => {
  const end = { ...position, ...absent, row: 0 };
  controller.screens = [{}, {}];
  controller.getScreenCabinets.mockImplementation((screen?: number) =>
    screen === 1 ? [position] : [end, position],
  );
  const result = await scan();
  expect(controller.diagnoseReceivingCard.mock.calls.map(([address]) => address)).toEqual([
    target,
    absent,
  ]);
  expect(result.screens[0]).toMatchObject([
    { card: 1, status: null },
    { card: 0, status: { temperature: 30 } },
  ]);
  expect(result.screens[1][0]).toMatchObject({ card: 0, status: { temperature: 30 } });
  expect(result.summary.expectedCards).toBe(2);
});

it('shows known positions while reloading, then replaces them before probing a changed layout', async () => {
  const gate = Promise.withResolvers<void>();
  controller.readStoredTopology.mockImplementationOnce(async () => {
    await gate.promise;
    controller.getScreenCabinets.mockReturnValue([position]);
  });
  const frames: unknown[] = [];
  const request = post('scan', {}, 'local', undefined, frames);
  await vi.waitFor(() => expect(frames).toMatchObject([{ layout: [{ card: 0 }, { card: 1 }] }]));
  expect(controller.diagnoseReceivingCard).not.toHaveBeenCalled();
  gate.resolve();
  await request;
  expect(frames.slice(1, 3)).toMatchObject([{ layout: [{ card: 0 }] }, { current: '0/0/0' }]);
  expect(controller.diagnoseReceivingCard).toHaveBeenCalledOnce();
});

it('streams the layout, active address and first result before the next reply', async () => {
  const gate = Promise.withResolvers<ReturnType<typeof response>>();
  controller.diagnoseReceivingCard.mockImplementation(async address =>
    address.receivingCard ? gate.promise : response(address),
  );
  const frames: unknown[] = [];
  const request = post('scan', {}, 'local', undefined, frames);
  await vi.waitFor(() => expect(frames).toHaveLength(4));
  expect(frames).toMatchObject([
    {
      layout: [
        { card: 0, row: 1 },
        { card: 1, row: 0 },
      ],
    },
    { current: '0/0/0' },
    { key: '0/0/0', fields: { status: { temperature: 30 } }, ethernet: { status: 'ok' } },
    { current: '0/0/1' },
  ]);
  expect(controller.isBusy).toBe(true);
  gate.resolve(response(absent));
  await request;
  expect(frames.slice(4)).toMatchObject([
    { key: '0/0/1', fields: { status: null }, ethernet: { status: 'timeout' } },
    { report: { scanId: expect.any(String), summary: { respondingCards: 1, expectedCards: 2 } } },
  ]);
});

it('drops an in-flight reply and stops before the next address after cancellation', async () => {
  const gate = Promise.withResolvers<ReturnType<typeof response>>();
  controller.diagnoseReceivingCard.mockReturnValueOnce(gate.promise);
  const frames: unknown[] = [];
  const cancel = new AbortController();
  const request = post('scan', {}, 'local', cancel.signal, frames);
  await vi.waitFor(() => expect(frames).toHaveLength(2));
  cancel.abort();
  await expect(request).rejects.toBe(cancel.signal.reason);
  gate.resolve(response(target));
  await vi.waitFor(() => expect(controller.isBusy).toBe(false));
  expect(frames).toHaveLength(2);
  expect(controller.diagnoseReceivingCard).toHaveBeenCalledOnce();
});

it('finishes a failed stream with an error and no usable scan', async () => {
  controller.diagnoseReceivingCard.mockRejectedValueOnce(new Error('Связь потеряна'));
  const frames: unknown[] = [];
  await post('scan', {}, 'local', undefined, frames);
  expect(frames.at(-1)).toEqual({ message: 'Связь потеряна' });
  expect(frames.some(frame => Object.hasOwn(frame as object, 'report'))).toBe(false);
});

it('rejects remote requests, forwarded ports, stale sessions and old libraries', async () => {
  expect((await post('scan', {}, 'remote')).status).toBe(403);
  expect((await post('scan', { connectionId: 'old' })).status).toBe(409);
  expect(supportsScreenCheck({ isSerial: true }, device.path)).toBe(false);
  const path = 'other/COM1';
  devices.set(path, controller);
  try {
    expect((await post('scan', { path })).status).toBe(404);
  } finally {
    devices.delete(path);
  }
  expect(controller.readStoredTopology).not.toHaveBeenCalled();
});

it('scans exact physical addresses without a reset and only compares matching layouts', async () => {
  const first = await scan();
  expect(first.cards[1].status).toBe('timeout');
  expect(first.revision).toBe('layout');
  expect(first.screens[0][0]).toMatchObject({ left: 0, top: 192, ...target });
  expect(controller.diagnoseScreen).toHaveBeenLastCalledWith({ senders: [0], receivingCards: [] });
  expect(controller.diagnoseReceivingCard.mock.calls).toEqual(
    [target, absent].map(address => [address, { model: false, bitErrors: true }]),
  );
  expect(first.summary.ports[0].bitErrors[0].change).toBe('baseline');
  const second = await scan();
  expect(second.summary.ports[0].bitErrors[0].delta).toBe(0);
  expect((await post('test', { ...test, scanId: first.scanId })).status).toBe(409);
  controller.getScreenCabinets.mockReturnValue([position]);
  expect((await post('test', { ...test, scanId: second.scanId })).status).toBe(409);
  expect((await scan()).summary.ports[0].bitErrors[0].change).toBe('baseline');
  expect(controller.runCabinetTest).not.toHaveBeenCalled();
});

it('only starts explicit tests on a responding card from this scan', async () => {
  const { scanId } = await scan();
  for (const card of ['0/0/1', '0/0/255', '0/1/1', target]) {
    expect((await post('test', { ...test, scanId, card })).status).toBe(400);
  }
  expect((await post('test', { ...test, scanId, pattern: 'other' })).status).toBe(400);
  expect(controller.runCabinetTest).not.toHaveBeenCalled();
  expect((await post('test', { ...test, scanId, pattern: 'identify' })).status).toBe(200);
  expect(controller.identifyCabinet).toHaveBeenCalledWith(
    target,
    expect.objectContaining({ mode: TestModeEnum.White_Mode, durationMs: 2000 }),
  );
  expect((await post('test', { ...test, scanId })).status).toBe(200);
  expect(controller.runCabinetTest).toHaveBeenCalledWith(
    [target],
    expect.objectContaining({ modes: undefined, durationMs: 2000 }),
  );
});

it('limits a group to responders on the verified screen, even for partial layouts', async () => {
  const second = { ...target, port: 1 };
  const other = { ...target, port: 2 };
  controller.screens = [{}, {}];
  controller.getScreenCabinets.mockImplementation((screen?: number) =>
    screen === 1
      ? [{ ...position, ...other }]
      : [position, { ...position, ...absent }, { ...position, ...second }],
  );
  const { scanId, groupTestAvailable } = await scan();
  expect(groupTestAvailable).toBe(true);
  const request = { ...test, scanId, groupScreen: 0 };
  for (const groupScreen of [-1, null, '0', 0.1, 1, 2]) {
    expect((await post('test', { ...request, groupScreen })).status).toBe(400);
  }
  expect(controller.runCabinetGroupTest).not.toHaveBeenCalled();
  for (const [pattern, modes] of [
    ['identify', [TestModeEnum.White_Mode]],
    ['rgb', undefined],
    [
      'lines',
      [
        TestModeEnum.HorizonLine_Mode,
        TestModeEnum.VerticalLine_Mode,
        TestModeEnum.InclineLine_Mode,
      ],
    ],
  ] as const) {
    expect((await post('test', { ...request, pattern })).status).toBe(200);
    expect(controller.runCabinetGroupTest).toHaveBeenLastCalledWith(
      [target, second],
      expect.objectContaining({ modes, durationMs: 2000, signal: expect.any(AbortSignal) }),
    );
  }
  controller.getScreenCabinets.mockReturnValue([position]);
  expect((await post('test', request)).status).toBe(409);
  expect(controller.runCabinetGroupTest).toHaveBeenCalledTimes(3);
  expect(controller.runCabinetTest).not.toHaveBeenCalled();
  expect(controller.identifyCabinet).not.toHaveBeenCalled();
});

it('does not silently fall back to a single test for an older preview', async () => {
  Reflect.deleteProperty(controller, 'runCabinetGroupTest');
  const { scanId, groupTestAvailable } = await scan();
  expect(groupTestAvailable).toBe(false);
  expect((await post('test', { ...test, scanId, groupScreen: 0 })).status).toBe(400);
  expect(controller.runCabinetTest).not.toHaveBeenCalled();
  expect((await post('test', { ...test, scanId })).status).toBe(200);
});

it('keeps the lock during restoration and only stops the matching operation', async () => {
  const { scanId } = await scan();
  const restoring = Promise.withResolvers<void>();
  const started = Promise.withResolvers<AbortSignal>();
  controller.runCabinetTest.mockImplementation(async (_, { signal }) => {
    started.resolve(signal);
    await once(signal, 'abort');
    await restoring.promise;
    signal.throwIfAborted();
  });
  const pending = post('test', { ...test, scanId });
  const signal = await started.promise;
  expect((await post('stop', { operationId: 'stale' })).status).toBe(409);
  expect(signal.aborted).toBe(false);
  expect((await post('stop', test)).status).toBe(204);
  expect(signal.aborted).toBe(true);
  expect((await post('scan')).status).toBe(409);
  restoring.resolve();
  expect(await (await pending).json()).toEqual({ stopped: true });
  expect(controller.isBusy).toBe(false);
});

it('reports a failed restoration even after Stop', async () => {
  const { scanId } = await scan();
  const started = Promise.withResolvers<void>();
  controller.identifyCabinet.mockImplementation(async (_, { signal }) => {
    started.resolve();
    await once(signal, 'abort');
    throw new AggregateError([signal.reason], 'restore');
  });
  const pending = post('test', { ...test, scanId, pattern: 'identify' });
  await started.promise;
  await post('stop', test);
  const response = await pending;
  expect(response.status).toBe(502);
  expect(await response.text()).toContain('Возврат исходного режима не подтверждён');
  expect((await post('test', { ...test, scanId })).status).toBe(409);
});

it('cancels the test if its window disconnects', async () => {
  const { scanId } = await scan();
  const client = new AbortController();
  const started = Promise.withResolvers<AbortSignal>();
  controller.runCabinetTest.mockImplementation(async (_, { signal }) => {
    started.resolve(signal);
    await once(signal, 'abort');
    signal.throwIfAborted();
  });
  const pending = post('test', { ...test, scanId }, 'local', client.signal);
  const signal = await started.promise;
  client.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await vi.waitFor(() => expect(signal.aborted && !controller.isBusy).toBe(true));
});

it('joins optional firmware by address and starts a fresh baseline after a counter reset', async () => {
  await scan();
  expect(controller.GetScreenAllPort).not.toHaveBeenCalled();
  invalidateScreenCheck(controller);
  const result = await post('scan', {
    selectors: [NovastarSelector.FPGA_Version, NovastarSelector.MCU_Version],
  });
  expect(result.status).toBe(200);
  const final = await result.json();
  expect(final.screens[0][0]).toMatchObject({
    card: 0,
    fpgaVersion: 'FPGA-X1',
    mcuVersion: 'MCU-X1',
  });
  expect(final.summary.ports[0].bitErrors[0].change).toBe('baseline');
});
