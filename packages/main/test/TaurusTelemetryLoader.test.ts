import { describe, expect, it, vi } from 'vitest';

import type { TaurusClient } from '@novastar/taurus';

import { NovastarSelector } from '/@common/helpers';

import TaurusTelemetryLoader, { readTaurusReceivingCards } from '../src/TaurusTelemetryLoader';

it('does not request card data after cancellation during the topology request', async () => {
  const topology = Promise.withResolvers<object>();
  const requestJson = vi.fn().mockReturnValueOnce(topology.promise).mockResolvedValue({});
  const loader = new TaurusTelemetryLoader({
    connection: { requestJson },
  } as unknown as TaurusClient);
  const run = loader.run({ selectors: new Set([NovastarSelector.Temperature]) });
  const stopped = loader.cancel();
  topology.resolve({ receiveCardRegionInfo: [{}] });
  await stopped;
  expect(await run).toEqual([]);
  expect(requestJson).toHaveBeenCalledTimes(1);
});

describe('readTaurusReceivingCards', () => {
  it('joins topology and monitor data and discards the -255 sensor sentinel', async () => {
    const topology = {
      receiveCardRegionInfo: [
        {
          X: 756,
          Y: 192,
          colIndexInScreen: 1,
          rowIndexInScreen: 1,
          senderIndex: 0,
          portIndex: 1,
          connectIndex: 3,
          width: 756,
          height: 192,
        },
      ],
    };
    const requestJson = vi
      .fn()
      .mockResolvedValueOnce(topology)
      .mockResolvedValueOnce({
        screenMonitorData: [
          {
            receiveCardMonitorInfo: {
              portIndex: 1,
              connectIndex: 3,
              temprature: -255,
              voltage: 3.7,
              deviceWorkState: 0,
              fpgaHardwareVersionInfo: '1.2.3',
              mcuHardwareVersionInfo: '',
            },
          },
        ],
      });
    const client = { connection: { requestJson } } as unknown as TaurusClient;

    const result = await readTaurusReceivingCards(
      client,
      new Set(Object.values(NovastarSelector).filter(value => typeof value === 'number')),
    );

    expect(requestJson).toHaveBeenNthCalledWith(1, { what: 33, type: 7, action: 5 });
    expect(requestJson).toHaveBeenNthCalledWith(2, { what: 33, type: 8, action: 5 }, topology);
    expect(result).toEqual([
      expect.objectContaining({
        column: 1,
        row: 1,
        port: 1,
        card: 3,
        width: 756,
        height: 192,
        working: true,
        temperature: null,
        voltage: 3.7,
        fpgaVersion: '1.2.3',
        mcuVersion: null,
      }),
    ]);
  });
});

function taurusClient() {
  const regions = [0, 1, 2].map(connectIndex => ({
    portIndex: 1,
    connectIndex,
    X: connectIndex * 128,
  }));
  const version = vi.fn(async ({ receiveCardList: [card] }) => ({
    receiveCardList: [{ ...card, modelId: card.connectedIndex ? 0x4802 : 0x4508 }],
  }));
  const requestJson = vi.fn(async (command, body) => {
    if (command.what === 0x2e) return version(body);
    if (command.type === 7) return { receiveCardRegionInfo: regions };
    return {
      screenMonitorData: regions.map(region => ({
        receiveCardMonitorInfo: {
          ...region,
          deviceWorkState: region.connectIndex === 2 ? 1 : 0,
          voltage: 3.3,
        },
      })),
    };
  });
  const client = { connection: { requestJson } } as unknown as TaurusClient;
  return { client, version, regions, requestJson };
}

const selectors = new Set([NovastarSelector.Model, NovastarSelector.Voltage]);

it('asks Taurus only for missing online models and invalidates on layout or client changes', async () => {
  const { client, version, regions, requestJson } = taurusClient();
  version.mockRejectedValueOnce(new Error('timeout'));
  const poll = () => readTaurusReceivingCards(client, selectors);
  const first = await poll();
  expect(first.map(c => c.modelId)).toEqual([undefined, 0x4802, undefined]);
  expect(first[0].voltage).toBe(3.3);
  expect(requestJson).toHaveBeenNthCalledWith(
    3,
    { what: 46, type: 7, action: 5 },
    { receiveCardList: [{ portIndex: 1, connectedIndex: 0 }] },
  );
  expect(requestJson).toHaveBeenCalledTimes(4);
  expect((await poll()).map(c => c.modelId)).toEqual([0x4508, 0x4802, undefined]);
  expect(version).toHaveBeenLastCalledWith({
    receiveCardList: [{ portIndex: 1, connectedIndex: 0 }],
  });
  await poll();
  expect(version).toHaveBeenCalledTimes(3);
  expect(requestJson).toHaveBeenCalledTimes(9);
  regions[0].X += 1;
  expect((await readTaurusReceivingCards(client, new Set()))[0]).not.toHaveProperty('modelId');
  expect(version).toHaveBeenCalledTimes(3);
  await poll();
  expect(version).toHaveBeenCalledTimes(5);
  await readTaurusReceivingCards({ ...client } as TaurusClient, selectors);
  expect(version).toHaveBeenCalledTimes(7);
});

it('does not cache invalid model IDs or another card’s reply', async () => {
  const { client, version } = taurusClient();
  version.mockResolvedValueOnce({
    receiveCardList: [{ portIndex: 0, connectedIndex: 0, modelId: 0x4508 }],
  });
  version.mockResolvedValueOnce({
    receiveCardList: [{ portIndex: 1, connectedIndex: 1, modelId: 0xffff }],
  });
  const first = await readTaurusReceivingCards(client, selectors);
  expect(first.every(card => card.modelId === undefined)).toBe(true);
  await readTaurusReceivingCards(client, selectors);
  expect(version).toHaveBeenCalledTimes(4);
});

it('stops before the next Taurus model request and discards a pending reply', async () => {
  const { client, version } = taurusClient();
  const loader = new TaurusTelemetryLoader(client);
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  version.mockImplementationOnce(async () => {
    started.resolve();
    await gate.promise;
    return { receiveCardList: [{ portIndex: 1, connectedIndex: 0, modelId: 0x4106 }] };
  });
  const run = loader.run({ selectors });
  await started.promise;
  const stopped = loader.cancel();
  gate.resolve();
  await stopped;
  expect(await run).toEqual([]);
  expect(version).toHaveBeenCalledTimes(1);
  expect((await loader.run({ selectors }))[0].modelId).toBe(0x4508);
});

it('publishes the Taurus layout and monitor values before the model replies', async () => {
  const { client, version } = taurusClient();
  const loader = new TaurusTelemetryLoader(client);
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  version.mockImplementationOnce(async ({ receiveCardList: [card] }) => {
    started.resolve();
    await gate.promise;
    return { receiveCardList: [{ ...card, modelId: 0x4508 }] };
  });
  const updates = vi.fn();
  const result = vi.fn();
  loader.on('cabinet', result);
  const run = loader.run({ selectors, onProgress: updates });
  await started.promise;
  expect(updates.mock.calls.map(([value]) => value)).toMatchObject([
    { layout: [{ card: 0 }, { card: 1 }, { card: 2 }] },
    { layout: [{ working: true, voltage: 3.3 }, { working: true }, { working: false }] },
    { current: '0/1/0' },
  ]);
  expect(result).not.toHaveBeenCalled();
  gate.resolve();
  await run;
  expect(result).toHaveBeenCalledTimes(3);
  expect(result.mock.calls[0][0].modelId).toBe(0x4508);
  expect(updates.mock.calls[1][0].layout[0]).not.toHaveProperty('modelId');
});
