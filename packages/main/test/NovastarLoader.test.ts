import type { ScreenConfigurator } from '@novastar/screen';
import { expect, it, vi } from 'vitest';

import { NovastarSelector } from '/@common/helpers';

import NovastarLoader from '../src/NovastarLoader';

vi.mock('@novastar/screen', () => ({
  getCabinetPosition: (_screen: unknown, sender: number, port: number, card: number) => ({
    sender,
    port,
    card,
  }),
}));

const options = {
  selectors: new Set([
    NovastarSelector.Temperature,
    NovastarSelector.FPGA_Version,
    NovastarSelector.MCU_Version,
  ]),
};

function setup() {
  const status = vi.fn().mockResolvedValue({ value: { temperature: 43 } });
  const fpga = vi.fn().mockResolvedValue({ value: 'fpga' });
  const mcu = vi.fn().mockResolvedValue({ value: 'mcu' });
  const controller = {
    configurationId: 'original',
    getScreenCabinets: vi.fn((index: number) => [{ index }]),
    diagnoseReceivingCard: vi.fn().mockResolvedValue({
      status: { outcome: 'ok', value: { temperature: 43 } },
      model: { outcome: 'ok', value: { modelId: 0x4508 } },
    }),
    screens: [{}, {}],
    GetScreenAllPort: vi.fn(() =>
      [0, 1].map(ScanIndex => ({ SenderIndex: 0, PortIndex: 0, ScanIndex })),
    ),
    ReadHWStatus: () => ({ next: status }),
    ReadReceivingCardFPGARemarks: () => ({ next: fpga }),
    ReadReceivingCardMCURemarks: () => ({ next: mcu }),
  };
  const loader = new NovastarLoader(controller as unknown as ScreenConfigurator);
  const cabinet = vi.fn();
  const finish = vi.fn();
  loader.on('cabinet', cabinet);
  loader.on('finish', finish);
  return { loader, controller, cabinet, finish, status, fpga, mcu };
}

it.each(['status', 'fpga', 'mcu'] as const)(
  'discards the pending %s reply, stops reading and allows a new poll',
  async stage => {
    const poll = setup();
    const { loader, cabinet, controller, finish, fpga, mcu } = poll;
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    poll[stage].mockImplementationOnce(async () => {
      started.resolve();
      await gate.promise;
      return { value: null };
    });
    const result = loader.run(options);
    await started.promise;
    const cancellation = loader.cancel();
    expect(finish).not.toHaveBeenCalled();
    gate.resolve();
    await cancellation;
    expect(await result).toEqual([]);
    expect(finish).toHaveBeenCalledTimes(1);
    expect(cabinet).not.toHaveBeenCalled();
    expect(controller.GetScreenAllPort).toHaveBeenCalledTimes(1);
    expect(fpga).toHaveBeenCalledTimes(stage === 'status' ? 0 : 1);
    expect(mcu).toHaveBeenCalledTimes(stage === 'mcu' ? 1 : 0);
    const retry = await loader.run(options);
    expect(retry).toHaveLength(4);
    expect(retry[3]).toMatchObject({
      screen: 1,
      card: 1,
      status: { temperature: 43 },
      fpgaVersion: 'fpga',
      mcuVersion: 'mcu',
    });
    expect(cabinet).toHaveBeenCalledTimes(4);
  },
);

it('retains completed cards and reads only the selected measurements', async () => {
  const { loader, fpga, status, mcu, cabinet } = setup();
  loader.once('cabinet', () => {
    void loader.cancel();
  });
  const result = await loader.run({ selectors: new Set([NovastarSelector.MCU_Version]) });
  expect(status).not.toHaveBeenCalled();
  expect(fpga).not.toHaveBeenCalled();
  expect(mcu).toHaveBeenCalledTimes(1);
  expect(result).toHaveLength(1);
  expect(cabinet).toHaveBeenCalledExactlyOnceWith(result[0]);
});

it('reuses models by physical address across screens and refreshes the status on each poll', async () => {
  const { loader, controller, status } = setup();
  const selectors = new Set([NovastarSelector.Temperature, NovastarSelector.Model]);
  const poll = () => loader.run({ selectors });
  expect((await poll())[0]).toMatchObject({ modelId: 0x4508, status: { temperature: 43 } });
  await poll();
  expect(status).not.toHaveBeenCalled();
  const probes = () =>
    controller.diagnoseReceivingCard.mock.calls.filter(([, options]) => options.model);
  expect(controller.diagnoseReceivingCard).toHaveBeenCalledTimes(8);
  expect(probes()).toHaveLength(2);
  controller.configurationId = 'reconnected';
  await poll();
  expect(probes()).toHaveLength(4);
  controller.getScreenCabinets.mockReturnValue([{ index: 4 }]);
  await poll();
  expect(probes()).toHaveLength(6);
  const plain = await loader.run({ selectors: new Set([NovastarSelector.Temperature]) });
  expect(plain[0]).not.toHaveProperty('modelId');
  expect(controller.diagnoseReceivingCard).toHaveBeenCalledTimes(16);
});

it('keeps the catalog candidates when hardware ID times out and retries just that address', async () => {
  const { loader, controller } = setup();
  controller.diagnoseReceivingCard.mockResolvedValueOnce({
    status: { outcome: 'ok', value: {} },
    model: { outcome: 'ok', value: { modelId: 0x4106, hardwareId: { outcome: 'timeout' } } },
  });
  const result = await loader.run({ selectors: new Set([NovastarSelector.Model]) });
  expect(result[0].modelId).toBe(0x4106);
  expect(result[0]).not.toHaveProperty('hardwareId');
  expect(controller.diagnoseReceivingCard.mock.calls.map(([, options]) => options.model)).toEqual([
    true,
    true,
    true,
    false,
  ]);
});

it('announces all screens before reading the first physical address', async () => {
  const { loader, controller, cabinet } = setup();
  controller.getScreenCabinets.mockImplementation(index => [
    { index, sender: 0, port: 0, receivingCard: 0 },
  ]);
  const onProgress = vi.fn();
  await loader.run({ ...options, onProgress });
  expect(onProgress.mock.calls[0][0]).toMatchObject({
    layout: [
      { screen: 0, card: 0 },
      { screen: 1, card: 0 },
    ],
  });
  expect(onProgress.mock.calls[1][0]).toEqual({ current: '0/0/0' });
  expect(onProgress.mock.invocationCallOrder[1]).toBeLessThan(cabinet.mock.invocationCallOrder[0]);
  expect(cabinet.mock.invocationCallOrder[0]).toBeLessThan(onProgress.mock.invocationCallOrder[2]);
});
