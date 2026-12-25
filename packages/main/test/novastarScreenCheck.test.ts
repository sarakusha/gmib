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
const report = {
  senders: [
    {
      sender: 0,
      receivingCards: [
        { target, status: { outcome: 'ok' }, bitErrors: { outcome: 'ok', value: 4 } },
        { target: absent, status: { outcome: 'timeout' } },
      ],
    },
  ],
  summary: { expectedCards: 2, respondingCards: 1, ports: [] },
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
  diagnoseScreen: vi.fn(async (_options: { model?: boolean }) => report),
  diagnoseReceivingCard: vi.fn(),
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
function post(action: string, body: object = {}, auth = 'local', signal?: AbortSignal) {
  return new Promise<Response>((resolve, reject) => {
    const req = { method: 'POST', url: '/' + action, body: { ...device, ...body } };
    const res = Object.assign(new EventEmitter(), {
      locals: { authorization: { kind: auth } },
      statusCode: 200,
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
  const sample = {
    ...report,
    senders: [
      {
        sender: 0,
        receivingCards: [
          { ...report.senders[0].receivingCards[0], model: probe },
          report.senders[0].receivingCards[1],
        ],
      },
    ],
  };
  controller.diagnoseScreen.mockImplementation(async () => sample);
  const read = async () => {
    const result = await post('scan', { selectors, connectionId: controller.configurationId });
    expect(result.status).toBe(200);
    return (await result.json()).screens[0][0];
  };
  expect((await scan()).screens[0][0]).not.toHaveProperty('modelId');
  expect(controller.diagnoseScreen.mock.lastCall?.[0]).not.toHaveProperty('model');
  expect(await read()).toMatchObject({ modelId: 0x4106, hardwareId: 0 });
  expect(controller.diagnoseScreen.mock.lastCall?.[0]).toHaveProperty('model', true);
  controller.diagnoseScreen.mockResolvedValue(report);
  invalidateScreenCheck(controller);
  expect(await read()).toMatchObject({ modelId: 0x4106, hardwareId: 0 });
  expect(controller.diagnoseScreen.mock.lastCall?.[0]).not.toHaveProperty('model');
  expect(controller.diagnoseReceivingCard).not.toHaveBeenCalled();
  expect((await scan()).screens[0][0]).not.toHaveProperty('modelId');
  controller.getScreenCabinets.mockReturnValue([{ ...position, left: 112 }]);
  controller.diagnoseScreen.mockResolvedValue(sample);
  await read();
  expect(controller.diagnoseScreen.mock.lastCall?.[0]).toHaveProperty('model', true);
  controller.configurationId = 'new-connection';
  await read();
  expect(controller.diagnoseScreen.mock.lastCall?.[0]).toHaveProperty('model', true);
});

it('retries only missing models on responding cards without losing the initial readings', async () => {
  const ok = { outcome: 'ok', value: { temperature: 30 } };
  const sample = {
    ...report,
    senders: [
      {
        sender: 0,
        receivingCards: [
          { target: absent, status: ok, model: { outcome: 'timeout' } },
          { target, status: ok, model: { outcome: 'ok', value: { modelId: 0x4508 } } },
        ],
      },
    ],
  };
  controller.diagnoseScreen.mockImplementation(async () => sample);
  controller.diagnoseReceivingCard.mockResolvedValueOnce({
    model: { outcome: 'ok', value: { modelId: 0x4802 } },
  });
  const read = async () =>
    (await (await post('scan', { selectors: [NovastarSelector.Model] })).json()).screens[0];
  const first = await read();
  expect(first[0].modelId).toBe(0x4508);
  expect(first[1]).not.toHaveProperty('modelId');
  expect(controller.diagnoseReceivingCard).not.toHaveBeenCalled();
  const second = await read();
  expect(second[1]).toMatchObject({ modelId: 0x4802, status: ok.value });
  expect((await read())[1].modelId).toBe(0x4802);
  expect(controller.diagnoseReceivingCard).toHaveBeenCalledExactlyOnceWith(absent, { model: true });
  controller.diagnoseScreen.mockResolvedValue(report);
  expect((await read())[1]).not.toHaveProperty('modelId');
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
  const options = { bitErrors: true, summary: true, receivingCards: [target, absent] };
  expect(controller.diagnoseScreen).toHaveBeenLastCalledWith({ ...options, previous: undefined });
  const second = await scan();
  expect(controller.diagnoseScreen).toHaveBeenLastCalledWith({ ...options, previous: report });
  expect((await post('test', { ...test, scanId: first.scanId })).status).toBe(409);
  controller.getScreenCabinets.mockReturnValue([position]);
  expect((await post('test', { ...test, scanId: second.scanId })).status).toBe(409);
  await scan();
  expect(controller.diagnoseScreen).toHaveBeenLastCalledWith({
    ...options,
    receivingCards: [target],
    previous: undefined,
  });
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
  controller.diagnoseScreen.mockResolvedValue({
    ...report,
    senders: [
      {
        sender: 0,
        receivingCards: [
          ...report.senders[0].receivingCards,
          { target: second, status: { outcome: 'ok' } },
          { target: other, status: { outcome: 'ok' } },
        ],
      },
    ],
  });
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
  expect((await result.json()).screens[0][0]).toMatchObject({
    card: 0,
    fpgaVersion: 'FPGA-X1',
    mcuVersion: 'MCU-X1',
  });
  expect(controller.diagnoseScreen).toHaveBeenLastCalledWith(
    expect.objectContaining({ previous: undefined }),
  );
});
