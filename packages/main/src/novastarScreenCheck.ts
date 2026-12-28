import { randomUUID } from 'node:crypto';
import { TestModeEnum } from '@novastar/native/TestMode';
import {
  analyzeScreenDiagnostics,
  type ReceivingCardDiagnostic,
  type ScreenConfigurator,
  type ScreenDiagnosticsReport,
} from '@novastar/screen';

import { type CabinetInfo, NovastarSelector } from '/@common/helpers';
import { classicCardKey, type ClassicCardTarget } from '/@common/classicReceivingCard';
import type {
  CabinetTestRequest,
  CabinetTestResult,
  ScanUpdate,
  ScreenCheckCabinet,
  ScreenCheckReport,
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
  | 'diagnoseScreen'
> {
  configurationId: string;
  screens: readonly unknown[];
  readStoredTopology(): Promise<void>;
  getScreenCabinets(index: number): ScreenCheckCabinet[];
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
    'diagnoseReceivingCard' in controller &&
    typeof controller.diagnoseReceivingCard === 'function' &&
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

const positions = (controller: CheckController) =>
  controller.screens.map((_, index) => controller.getScreenCabinets(index));

const cells = (screens: ScreenCheckCabinet[][]): CabinetInfo[][] =>
  screens.map((items, screen) => items.map(c => ({ ...c, screen, card: c.receivingCard })));

// Already known positions are safe to display while we verify the current layout.
// Never use this preview to address a card or enable a write.
export function previewScreen(controller: CheckController, send: (update: ScanUpdate) => void) {
  const known = positions(controller);
  const fingerprint = JSON.stringify(known);
  if (known.some(items => items.length)) send({ layout: cells(known).flat() });
  return fingerprint;
}

function screenLayout(controller: CheckController) {
  const targets = new Map<string, ClassicCardTarget>();
  const screens = positions(controller);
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
  progress?: (update: ScanUpdate) => void,
  previewLayout?: string,
): Promise<ScreenCheckReport> {
  const previous = scans.get(controller);
  scans.delete(controller);
  const { screens, targets, layout } = screenLayout(controller);
  const models = diagnosticCardModels(controller, layout, controller.configurationId);
  const showModels = selectors.includes(NovastarSelector.Model);
  if (!targets.size) throw new RangeError('В схеме экрана нет приёмных карт.');
  assertCurrent();
  const telemetry = cells(screens);
  if (layout !== previewLayout) progress?.({ layout: cells(screens).flat() });

  // Probe senders once. Splitting the bulk read at card boundaries lets us publish
  // completed addresses, check cancellation and skip cached model reads individually.
  const bySender = new Map<number, ReceivingCardDiagnostic[]>();
  for (const { sender } of targets.values()) {
    if (!bySender.has(sender)) bySender.set(sender, []);
  }
  const headers = await controller.diagnoseScreen({
    senders: [...bySender.keys()],
    receivingCards: [],
  });
  assertCurrent();
  const readings = new Map<string, Partial<CabinetInfo>>();
  const cards: ScreenCheckReport['cards'] = [];
  // Start at the head of each cable, even if a reversed row comes first on screen.
  const chain = [...targets.values()].sort(
    (a, b) => a.sender - b.sender || a.port - b.port || a.receivingCard - b.receivingCard,
  );
  for (const target of chain) {
    const key = classicCardKey(target);
    const cached = showModels ? models.get(key) : undefined;
    progress?.({ current: key });
    const diagnostic = await controller.diagnoseReceivingCard(target, {
      bitErrors: true,
      model: showModels && !cached,
    });
    assertCurrent();
    bySender.get(target.sender)!.push(diagnostic);
    const { status, bitErrors, model } = diagnostic;
    const fields: Partial<CabinetInfo> = {
      status: status.outcome === 'ok' ? status.value : null,
    };
    if (showModels && status.outcome === 'ok')
      Object.assign(fields, cached ?? rememberCardModel(models, key, model));
    readings.set(key, fields);
    const ethernet = { target, status: status.outcome, bitErrors };
    cards.push(ethernet);
    progress?.({ key, fields, ethernet });
  }
  for (const [screen, items] of screens.entries()) {
    items.forEach((c, i) => Object.assign(telemetry[screen][i], readings.get(classicCardKey(c))));
  }
  const report: ScreenDiagnosticsReport = {
    senders: headers.senders.map(sender => ({
      ...sender,
      receivingCards: bySender.get(sender.sender) ?? [],
    })),
  };
  const summary = analyzeScreenDiagnostics(
    report,
    previous?.connectionId === controller.configurationId && previous.layout === layout
      ? previous.report
      : undefined,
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
        const key = classicCardKey({ sender, port, receivingCard });
        const item = byAddress.get(key);
        if (!item) throw new StaleScreenCheck();
        progress?.({ current: key });
        const fields: Partial<CabinetInfo> = {};
        if (fpga) {
          fields.fpgaVersion = (await fpgaVersions.next()).value;
          assertCurrent();
        }
        if (mcu) {
          fields.mcuVersion = (await mcuVersions.next()).value;
          assertCurrent();
        }
        Object.assign(item, fields);
        progress?.({ key, fields });
      }
    }
  }
  assertCurrent();
  const scanId = randomUUID();
  scans.set(controller, { connectionId: controller.configurationId, layout, scanId, report });
  return {
    scanId,
    revision,
    summary,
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
