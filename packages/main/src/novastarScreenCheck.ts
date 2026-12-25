import { randomUUID } from 'node:crypto';
import { TestModeEnum } from '@novastar/native/TestMode';
import type {
  ScreenConfigurator,
  ScreenDiagnosticsOptions,
  ScreenDiagnosticsReport,
} from '@novastar/screen';

import { type CabinetInfo, NovastarSelector } from '/@common/helpers';
import { classicCardKey, type ClassicCardTarget } from '/@common/classicReceivingCard';
import type {
  CabinetTestRequest,
  CabinetTestResult,
  ScreenCheckCabinet,
  ScreenCheckReport,
  ScreenCheckSummary,
} from '/@common/novastarScreenCheck';

import { diagnosticCardModels, rememberCardModel } from './diagnosticCardModels';

// Narrow the local @novastar/screen preview at runtime. The published 3.1 API lacks
// cabinet tests and per-port summaries. Remove this boundary after the dependency bump.
type TestOptions = { signal: AbortSignal; durationMs: number };
type PatternOptions = TestOptions & {
  modes?: readonly (
    | TestModeEnum.White_Mode
    | TestModeEnum.HorizonLine_Mode
    | TestModeEnum.VerticalLine_Mode
    | TestModeEnum.InclineLine_Mode
  )[];
};
interface CheckController extends Pick<
  ScreenConfigurator,
  | 'GetScreenAllPort'
  | 'ReadReceivingCardFPGARemarks'
  | 'ReadReceivingCardMCURemarks'
  | 'diagnoseReceivingCard'
> {
  configurationId: string;
  screens: readonly unknown[];
  readStoredTopology(): Promise<void>;
  getScreenCabinets(index: number): ScreenCheckCabinet[];
  diagnoseScreen(
    options: ScreenDiagnosticsOptions & {
      summary: true;
      previous?: ScreenDiagnosticsReport;
    },
  ): Promise<ScreenDiagnosticsReport & { summary?: ScreenCheckSummary }>;
  identifyCabinet(
    target: ClassicCardTarget,
    options: TestOptions & { mode: TestModeEnum.White_Mode },
  ): Promise<void>;
  runCabinetTest(targets: ClassicCardTarget[], options: PatternOptions): Promise<void>;
  runCabinetGroupTest?(targets: ClassicCardTarget[], options: PatternOptions): Promise<void>;
}

export function supportsScreenCheck(
  controller: { isSerial?: boolean },
  address: string,
): controller is CheckController & { isSerial?: boolean } {
  if (controller.isSerial && !address.startsWith('/')) return false;
  return (
    'getScreenCabinets' in controller &&
    typeof controller.getScreenCabinets === 'function' &&
    'identifyCabinet' in controller &&
    typeof controller.identifyCabinet === 'function' &&
    'runCabinetTest' in controller &&
    typeof controller.runCabinetTest === 'function'
  );
}

type Scan = {
  connectionId: string;
  layout: string;
  scanId: string;
  report: ScreenDiagnosticsReport;
};
const scans = new WeakMap<object, Scan>();

export class StaleScreenCheck extends Error {
  constructor() {
    super('Схема или подключение изменились. Проверьте связь заново.');
  }
}

// Use the library's routing order and grid coordinates for both display and targeting.
function screenLayout(controller: CheckController) {
  const targets = new Map<string, ClassicCardTarget>();
  const screens = controller.screens.map((_, index) => controller.getScreenCabinets(index));
  for (const screen of screens) {
    for (const { sender, port, receivingCard } of screen) {
      const target = { sender, port, receivingCard };
      targets.set(classicCardKey(target), target);
    }
  }
  return { screens, targets, layout: JSON.stringify(screens) };
}

/** A reset starts a new baseline, even if an acknowledgement is lost. */
export function invalidateScreenCheck(controller: object) {
  scans.delete(controller);
}

/** Read-only. Compare counters only for the same connection and physical layout. */
export async function scanScreen(
  controller: CheckController,
  assertCurrent: () => void,
  revision: string | undefined,
  selectors: number[],
): Promise<ScreenCheckReport> {
  const previous = scans.get(controller);
  scans.delete(controller);
  const { screens, targets, layout } = screenLayout(controller);
  const models = diagnosticCardModels(controller, layout, controller.configurationId);
  const showModels = selectors.includes(NovastarSelector.Model);
  const probeAllModels = showModels && !models.size;
  if (!targets.size) throw new RangeError('В схеме экрана нет приёмных карт.');
  const report = await controller.diagnoseScreen({
    receivingCards: [...targets.values()],
    ...(probeAllModels && { model: true }),
    bitErrors: true,
    summary: true,
    previous:
      previous?.connectionId === controller.configurationId && previous.layout === layout
        ? previous.report
        : undefined,
  });
  assertCurrent();
  if (!report.summary) throw new Error('Библиотека NovaStar не вернула сводку проверки.');
  const readings = new Map<string, Pick<CabinetInfo, 'status' | 'modelId' | 'hardwareId'>>();
  for (const sender of report.senders) {
    for (const { target, status, model } of sender.receivingCards) {
      const key = classicCardKey(target);
      const reading = { status: status.outcome === 'ok' ? status.value : null };
      readings.set(key, reading);
      if (!showModels || status.outcome !== 'ok') continue;
      let identity = models.get(key);
      if (!identity) {
        // The bulk API enables the probe for the whole screen. On a partial hit, retry only
        // missing addresses, keeping the original status and Ethernet counter baseline.
        const probe = probeAllModels
          ? model
          : (await controller.diagnoseReceivingCard(target, { model: true })).model;
        assertCurrent();
        identity = rememberCardModel(models, key, probe);
      }
      Object.assign(reading, identity);
    }
  }
  const telemetry: CabinetInfo[][] = screens.map((items, screen) =>
    items.map(c => ({
      ...c,
      screen,
      card: c.receivingCard,
      ...readings.get(classicCardKey(c)),
    })),
  );
  // The library iterates firmware remarks in physical chain order, not grid order.
  const fpga = selectors.includes(NovastarSelector.FPGA_Version);
  const mcu = selectors.includes(NovastarSelector.MCU_Version);
  if (fpga || mcu) {
    for (const [screen, items] of telemetry.entries()) {
      const byAddress = new Map(
        items.map(item => [classicCardKey({ ...item, receivingCard: item.card }), item]),
      );
      const fpgaVersions = controller.ReadReceivingCardFPGARemarks(screen);
      const mcuVersions = controller.ReadReceivingCardMCURemarks(screen);
      for (const {
        SenderIndex: sender,
        PortIndex: port,
        ScanIndex: receivingCard,
      } of controller.GetScreenAllPort(screen, true)) {
        assertCurrent();
        const item = byAddress.get(classicCardKey({ sender, port, receivingCard }));
        if (!item) throw new StaleScreenCheck();
        if (fpga) item.fpgaVersion = (await fpgaVersions.next()).value;
        if (mcu) item.mcuVersion = (await mcuVersions.next()).value;
      }
    }
  }
  assertCurrent();
  const scanId = randomUUID();
  scans.set(controller, { connectionId: controller.configurationId, layout, scanId, report });
  const cards = report.senders.flatMap(sender =>
    sender.receivingCards.map(({ target, status, bitErrors }) => ({
      target,
      status: status.outcome,
      bitErrors,
    })),
  );
  return {
    scanId,
    revision,
    summary: report.summary,
    cards,
    screens: telemetry,
    groupTestAvailable: typeof controller.runCabinetGroupTest === 'function',
  };
}

const durationMs = 2000;
const lines = [
  TestModeEnum.HorizonLine_Mode,
  TestModeEnum.VerticalLine_Mode,
  TestModeEnum.InclineLine_Mode,
] as const;

/** Keep the controller locked until the library has checked restoration, even on Stop. */
export async function testCabinet(
  controller: CheckController,
  { card, scanId, pattern, groupScreen }: CabinetTestRequest,
  assertCurrent: () => void,
  signal: AbortSignal,
): Promise<CabinetTestResult> {
  const scan = scans.get(controller);
  if (!scan || scan.connectionId !== controller.configurationId || scan.scanId !== scanId)
    throw new StaleScreenCheck();
  const responding = new Set(
    scan.report.senders.flatMap(sender =>
      sender.receivingCards
        .filter(item => item.status.outcome === 'ok')
        .map(item => classicCardKey(item.target)),
    ),
  );
  if (!responding.has(card)) throw new RangeError('Выберите карту, ответившую при проверке связи.');
  if (pattern !== 'identify' && pattern !== 'rgb' && pattern !== 'lines')
    throw new RangeError('Неизвестный тест кабинета.');
  if (groupScreen !== undefined && (!Number.isSafeInteger(groupScreen) || groupScreen < 0))
    throw new RangeError('Неизвестный экран.');
  await controller.readStoredTopology();
  assertCurrent();
  const { targets, layout, screens } = screenLayout(controller);
  const target = targets.get(card);
  if (!target || layout !== scan.layout) {
    scans.delete(controller);
    throw new StaleScreenCheck();
  }
  try {
    signal.throwIfAborted();
    const options = { signal, durationMs };
    const modes = pattern === 'lines' ? lines : undefined;
    if (groupScreen !== undefined) {
      if (typeof controller.runCabinetGroupTest !== 'function')
        throw new RangeError('Библиотека NovaStar не поддерживает общий тест экрана.');
      // Resolve the scope from the verified layout, never from a client-supplied list or broadcast.
      const screen = screens[groupScreen];
      if (!screen?.some(item => classicCardKey(item) === card))
        throw new RangeError('Выбранная карта не относится к этому экрану.');
      const group = screen
        .filter(item => responding.has(classicCardKey(item)))
        .map(({ sender, port, receivingCard }) => ({ sender, port, receivingCard }));
      await controller.runCabinetGroupTest(group, {
        ...options,
        modes: pattern === 'identify' ? [TestModeEnum.White_Mode] : modes,
      });
    } else if (pattern === 'identify') {
      await controller.identifyCabinet(target, { ...options, mode: TestModeEnum.White_Mode });
    } else {
      await controller.runCabinetTest([target], { ...options, modes });
    }
    return { stopped: false };
  } catch (error) {
    if (error instanceof AggregateError) {
      scans.delete(controller);
      throw new Error(
        'Возврат исходного режима не подтверждён. Проверьте изображение и связь с картой.',
        { cause: error },
      );
    }
    if (signal.aborted && error instanceof Error && error.name === 'AbortError')
      return { stopped: true };
    throw error;
  }
}
