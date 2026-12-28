import type { TaurusClient } from '@novastar/taurus';

import type { RunnableEvents } from '/@common/Runnable';
import Runnable from '/@common/Runnable';
import type { CabinetInfo, NovastarOptions } from '/@common/helpers';
import { cabinetAddress } from '/@common/novastarPoll';
import { NovastarSelector } from '/@common/helpers';
import { diagnosticCardModels, validModelId } from './diagnosticCardModels';

type TaurusRegion = {
  X?: unknown;
  Y?: unknown;
  colIndexInScreen?: unknown;
  rowIndexInScreen?: unknown;
  senderIndex?: unknown;
  portIndex?: unknown;
  connectIndex?: unknown;
  width?: unknown;
  height?: unknown;
};

type TaurusTopology = { receiveCardRegionInfo?: TaurusRegion[] };

type TaurusCardMonitor = {
  portIndex?: unknown;
  connectIndex?: unknown;
  temprature?: unknown;
  voltage?: unknown;
  deviceWorkState?: unknown;
  remarksVersionInfo?: unknown;
  fpgaHardwareVersionInfo?: unknown;
  mcuHardwareVersionInfo?: unknown;
};

type TaurusMonitorResult = {
  screenMonitorData?: Array<{ receiveCardMonitorInfo?: TaurusCardMonitor }>;
};

const number = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const validReading = (value: unknown): number | null => {
  const result = number(value, -255);
  return result === -255 ? null : result;
};

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

// Same addressed read as @novastar/taurus TaurusClient.getReceivingCardVersions.
// The batch method also repeats the topology and monitor reads and cannot stop between cards.
const readCardVersion = { what: 0x2e, type: 7, action: 5 };
type CardVersion = { portIndex: number; connectedIndex: number; modelId?: number };

async function readModelId(client: TaurusClient, port: number, card: number) {
  try {
    const result = await client.connection.requestJson<{ receiveCardList?: CardVersion[] }>(
      readCardVersion,
      { receiveCardList: [{ portIndex: port, connectedIndex: card }] },
    );
    return result.receiveCardList?.find(
      entry => entry.portIndex === port && entry.connectedIndex === card,
    )?.modelId;
  } catch {
    // Model support is optional. Retain the monitor values and retry on the next poll.
    return undefined;
  }
}

export const readTaurusReceivingCards = async (
  client: TaurusClient,
  selectors: Set<NovastarSelector>,
  isCanceled: () => boolean = () => false,
  onProgress?: NovastarOptions['onProgress'],
  onCard?: (card: CabinetInfo) => void,
): Promise<CabinetInfo[]> => {
  if (isCanceled()) return [];
  const topology = await client.connection.requestJson<TaurusTopology>({
    what: 33,
    type: 7,
    action: 5,
  });
  if (isCanceled()) return [];
  const regions = topology.receiveCardRegionInfo ?? [];
  const layout = regions.map(region => ({
    screen: 0,
    column: number(region.colIndexInScreen),
    row: number(region.rowIndexInScreen),
    left: number(region.X),
    top: number(region.Y),
    sender: number(region.senderIndex),
    port: number(region.portIndex),
    card: number(region.connectIndex),
    width: number(region.width),
    height: number(region.height),
  }));
  onProgress?.({ layout });
  const telemetry = await client.connection.requestJson<TaurusMonitorResult>(
    { what: 33, type: 8, action: 5 },
    topology,
  );
  if (isCanceled()) return [];
  const monitorByAddress = new Map(
    (telemetry.screenMonitorData ?? []).map(({ receiveCardMonitorInfo = {} }) => [
      `${number(receiveCardMonitorInfo.portIndex)}:${number(receiveCardMonitorInfo.connectIndex)}`,
      receiveCardMonitorInfo,
    ]),
  );

  const models = diagnosticCardModels(client, JSON.stringify(regions));
  const cards: CabinetInfo[] = layout.map(region => {
    const { port, card } = region;
    const monitor = monitorByAddress.get(`${port}:${card}`);
    return {
      ...region,
      working: number(monitor?.deviceWorkState, 1) === 0,
      temperature: selectors.has(NovastarSelector.Temperature)
        ? validReading(monitor?.temprature)
        : undefined,
      voltage: selectors.has(NovastarSelector.Voltage) ? validReading(monitor?.voltage) : undefined,
      fpgaVersion: selectors.has(NovastarSelector.FPGA_Version)
        ? text(monitor?.fpgaHardwareVersionInfo)
        : undefined,
      mcuVersion: selectors.has(NovastarSelector.MCU_Version)
        ? text(monitor?.mcuHardwareVersionInfo)
        : undefined,
      remarksVersion: text(monitor?.remarksVersionInfo),
    };
  });
  const showModels = selectors.has(NovastarSelector.Model);
  // Monitoring answers for the whole screen. Show these readings while model probes run.
  if (showModels) onProgress?.({ layout: cards.map(info => ({ ...info })) });
  const attempted = new Set<string>();
  for (const info of cards) {
    if (isCanceled()) return [];
    if (showModels && info.working) {
      const key = `${info.port}:${info.card}`;
      if (!models.has(key) && !attempted.has(key)) {
        attempted.add(key);
        onProgress?.({ current: cabinetAddress(info) });
        const modelId = await readModelId(client, info.port, info.card);
        if (isCanceled()) return [];
        if (validModelId(modelId)) models.set(key, { modelId });
      }
      Object.assign(info, models.get(key));
    }
    onCard?.(info);
  }
  return cards;
};

interface TaurusTelemetryLoaderEvents extends RunnableEvents {
  cabinet: (info: CabinetInfo) => void;
}

export default class TaurusTelemetryLoader extends Runnable<
  NovastarOptions,
  TaurusTelemetryLoaderEvents,
  CabinetInfo[]
> {
  constructor(readonly client: TaurusClient) {
    super();
  }

  protected async runImpl({ selectors, onProgress }: NovastarOptions): Promise<CabinetInfo[]> {
    return readTaurusReceivingCards(
      this.client,
      selectors,
      () => this.isCanceled,
      onProgress,
      info => this.emit('cabinet', info),
    );
  }
}
