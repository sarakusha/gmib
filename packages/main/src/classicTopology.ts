import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import debugFactory from 'debug';

import { ResponseError, TimeoutError } from '@novastar/codec';
import AddressMapping from '@novastar/native/AddressMapping';
import { makeStruct } from '@novastar/native/common';
import { GraphicsDVIPortInfo } from '@novastar/native/GraphicsDVIPortInfo';
import MaxValue from '@novastar/native/MaxValue';
import { NSCardTypeEnum } from '@novastar/native/NSCardType';
import SystemAddress from '@novastar/native/SystemAddress';
import { VirtualModeTypeEnum } from '@novastar/native/VirtualModeType';
import {
  decodeScreenConfig,
  encodeScreenConfig,
  isComplexScreen,
  isHorizontalConnection,
  isLeftConnection,
  isSimpleScreen,
  isStandardScreen,
  isTopConnection,
  type LEDDisplayInfo,
  type OscfgConfig,
  type ScrConfig,
  type ScreenConfigurator,
} from '@novastar/screen';

import localConfig from './localConfig';
import { MAX_CLASSIC_FILE_BYTES } from '/@common/classicConfiguration';

import type {
  ClassicCabinet,
  ClassicTopologyInspection,
  ClassicTopologyState,
  ClassicTopologySummary,
  ClassicTopologyTarget,
} from '/@common/classicTopology';

type TopologyController = ScreenConfigurator & {
  readStoredTopology?(): Promise<void>;
  readTopologyVirtualMap?(sender: number): Promise<number | undefined>;
};

const addressOrder = (left: ClassicTopologyTarget, right: ClassicTopologyTarget) =>
  left.sender - right.sender || left.port - right.port || left.receivingCard - right.receivingCard;

function cabinets(screen: LEDDisplayInfo): ClassicCabinet[] {
  if (isSimpleScreen(screen)) {
    const { PixelColsInScanBd: width, PixelRowsInScanBd: height } = screen;
    return screen.PortScanBdInfoList.flatMap(port => {
      const firstColumn = port.ScanBdBegColNo ?? 0;
      const firstRow = port.ScanBdBegRowNo ?? 0;
      const columns = (port.ScanBdEndColNo ?? 0) - firstColumn;
      const rows = (port.ScanBdEndRowNo ?? 0) - firstRow;
      if (columns <= 0 || rows <= 0 || columns * rows > Number(MaxValue.MAX_PORT_LOADED_COUNT)) {
        throw new RangeError('Некорректное число карт на порту в топологии SCR');
      }
      const pattern = port.ConnectType ?? 0;
      const horizontal = isHorizontalConnection(pattern);
      const cards: ClassicCabinet[] = [];
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const xIndex = isLeftConnection(pattern) ? column : columns - 1 - column;
          const yIndex = isTopConnection(pattern) ? row : rows - 1 - row;
          const [line, index, stride] = horizontal
            ? [yIndex, xIndex, columns]
            : [xIndex, yIndex, rows];
          cards.push({
            sender: screen.SenderIndex ?? 0,
            port: port.PortIndex ?? 0,
            receivingCard: line * stride + (line % 2 ? stride - 1 - index : index),
            x: (screen.X ?? 0) + (firstColumn + column) * width,
            y: (screen.Y ?? 0) + (firstRow + row) * height,
            width,
            height,
          });
        }
      }
      return cards;
    });
  }

  const standard = isStandardScreen(screen);
  if (!standard && !isComplexScreen(screen)) throw new TypeError('Неизвестный тип экрана SCR');
  const regions = standard ? screen.ScannerRegionList : screen.ScanBoardRegionInfoList;
  return regions
    .filter(
      region =>
        !standard ||
        (region.SenderIndex !== SystemAddress.SENDER_BROADCAST_ADDRESS &&
          (region.Width !== 0 ||
            region.Height !== 0 ||
            Boolean(region.SenderIndex || region.PortIndex || region.ConnectIndex))),
    )
    .map(region => ({
      sender: region.SenderIndex ?? 0,
      port: region.PortIndex ?? 0,
      receivingCard: region.ConnectIndex ?? 0,
      x: region.X ?? 0,
      y: region.Y ?? 0,
      width: region.Width,
      height: region.Height,
      input: region.DVIIndex ?? 0,
    }));
}

function describeTopology(screens: readonly LEDDisplayInfo[]) {
  return screens.map(screen => ({
    type: screen.Type,
    x: isComplexScreen(screen) ? undefined : (screen.X ?? 0),
    y: isComplexScreen(screen) ? undefined : (screen.Y ?? 0),
    virtualMode: screen.VirtualMode ?? 0,
    inputOffsets: isSimpleScreen(screen)
      ? []
      : Object.entries(screen.DVIOffest ?? {}).filter(([, offset]) => offset?.x || offset?.y),
    cabinets: cabinets(screen).sort(addressOrder),
  }));
}

function summarize(screens: readonly LEDDisplayInfo[]): ClassicTopologySummary {
  const targets: ClassicTopologyTarget[] = [];
  const summary = describeTopology(screens).map((screen, index) => {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    const ports = new Set<number>();
    for (const { sender, port, receivingCard, x, y, width, height } of screen.cabinets) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + width);
      bottom = Math.max(bottom, y + height);
      ports.add(port);
      targets.push({ sender, port, receivingCard });
    }
    const cards = screen.cabinets.length;
    const source = screens[index];
    const offset = isComplexScreen(source)
      ? cards &&
        source.ScanBoardRegionInfoList.every(
          region => Number.isFinite(region.X) && Number.isFinite(region.Y),
        )
        ? { x: left, y: top }
        : undefined
      : { x: source.X ?? 0, y: source.Y ?? 0 };
    return {
      offset,
      width: cards ? right - left : 0,
      height: cards ? bottom - top : 0,
      cards,
      cabinets: screen.cabinets,
      ports: [...ports].sort((a, b) => a - b),
    };
  });
  return { screens: summary, targets: targets.sort(addressOrder) };
}

function hardwareKey(controller: ScreenConfigurator): string | undefined {
  const ids = [...controller.devices].map(({ model, mac }) =>
    /^(?:[\da-f]{2}:)*[\da-f]{2}$/i.test(mac) &&
    !/^(?:00(?::|$))+$/.test(mac) &&
    !/^(?:ff(?::|$))+$/i.test(mac)
      ? `${model}-${mac.toLowerCase()}`
      : '',
  );
  return ids.length && !ids.includes('') && ids.length === new Set(ids).size
    ? ids.join('_')
    : undefined;
}

const getBackups = () => localConfig.get('classicTopologyBackups') ?? {};

// Use physical routes and geometry, not the abbreviated UI table or regenerated SCR metadata.
// Include the rollback so a stale confirmation cannot restore a different snapshot.
function topologyRevision(key: string, config: ScrConfig, backup: string | undefined) {
  const layout = {
    key,
    screens: describeTopology(config.screens),
    virtual: config.screens.map(screen => [
      screen.ScrAdjustParams?.VirtualMap,
      screen.VirtualModeParams,
    ]),
    modulations: config.modulations,
  };
  return createHash('sha256')
    .update(JSON.stringify(layout))
    .update(backup ?? '')
    .digest('hex');
}

export class ClassicTopologyChangedError extends Error {
  constructor() {
    super('Топология или резервная копия изменилась. Проверьте схему ещё раз перед записью.');
  }
}

function assertRevision(controller: ScreenConfigurator, config: ScrConfig, expected: string) {
  const key = hardwareKey(controller);
  if (!key || topologyRevision(key, config, getBackups()[key]) !== expected) {
    throw new ClassicTopologyChangedError();
  }
  return key;
}

function readBackup(value: string) {
  const { scr, virtualModes, storedOnly, createdAt } = JSON.parse(value) as {
    createdAt?: number;
    scr: string;
    virtualModes: LEDDisplayInfo['VirtualModeParams'][];
    storedOnly?: boolean;
  };
  const topology = decodeScreenConfig(Buffer.from(scr, 'base64'));
  return {
    storedOnly,
    createdAt,
    topology: {
      ...topology,
      screens: topology.screens.map((screen, index) =>
        virtualModes[index] ? { ...screen, VirtualModeParams: virtualModes[index] } : screen,
      ),
    },
  };
}

export function assertSameScrLayout(current: ScrConfig, saved: ScrConfig | undefined) {
  if (
    !saved ||
    !isDeepStrictEqual(describeTopology(current.screens), describeTopology(saved.screens))
  ) {
    throw new Error('Текущая топология не сохраняется в резервной копии SCR без изменений');
  }
}

function encodeCheckedScr(current: ScrConfig) {
  const bytes = encodeScreenConfig(current);
  assertSameScrLayout(current, decodeScreenConfig(bytes));
  return bytes;
}

function encodeBackup(current: ScrConfig, storedOnly: boolean): string {
  return JSON.stringify({
    scr: encodeCheckedScr(current).toString('base64'),
    virtualModes: current.screens.map(screen => screen.VirtualModeParams),
    storedOnly,
    createdAt: Date.now(),
  });
}

const archive = (screen: ScrConfig): OscfgConfig => ({
  screen,
  receivingCards: [],
  readFailures: [],
});

const restoreOptions = { topology: true, persist: { topology: true } };

function assertSameSenders(previous: ClassicTopologySummary, next: ClassicTopologySummary): void {
  const senders = (topology: ClassicTopologySummary) =>
    new Set(topology.targets.map(card => card.sender));
  if (!isDeepStrictEqual(senders(previous), senders(next))) {
    throw new Error(
      'Набор задействованных контроллеров должен совпадать: схема на исключённых контроллерах сохранится',
    );
  }
}

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:master`);
const incompleteRead =
  'Контроллер не ответил на запрос виртуального режима. Доступна сохранённая схема. Для записи требуется полное чтение.';

const isOrdinaryRgb = (config: ScrConfig) =>
  config.screens.length > 0 &&
  config.screens.every(
    screen =>
      (screen.VirtualMode ?? VirtualModeTypeEnum.Disable) === VirtualModeTypeEnum.Disable &&
      !screen.VirtualModeParams?.IsVirtualScreen,
  );

type TopologyRead = { config?: ScrConfig; warning?: string; storedOnly: boolean };

async function readTopology(controller: TopologyController): Promise<TopologyRead> {
  try {
    return { config: await controller.readTopology(), storedOnly: false };
  } catch (error) {
    if (
      !(error instanceof TimeoutError) ||
      error.tag !== 'ReadTopologyVirtualMode' ||
      !controller.readStoredTopology
    ) {
      throw error;
    }
    await controller.readStoredTopology();
    debug(
      'SCR virtual mode read timed out at sender %d register 0x%s, models %o, stored virtual modes %o',
      error.req.destination,
      error.req.address.toString(16),
      controller.devices.map(device => device.model),
      controller.screens.map(screen => screen.VirtualMode),
    );
    if (
      (error.req.address === Number(AddressMapping.VirtualMapAddrNew) ||
        error.req.address === Number(AddressMapping.VirtualModeAddrNew)) &&
      controller.readTopologyVirtualMap &&
      error.req.destination === 0 &&
      controller.devices.length === 1 &&
      controller.devices[0].model === Number(NSCardTypeEnum.Sender)
    ) {
      // The timeout occurred after SDK read and parsed NSSD. Match the SDK's SCR envelope
      // for NSSD exports. ScreenInfoAccessor.NewSoftSpaceReadCompeleteCallBack also
      // uses the parsed screen description when the supplemental virtual read failed.
      const config: ScrConfig = {
        version: 1006,
        dviVersion: 1001,
        dviInfo: makeStruct(GraphicsDVIPortInfo, {}),
        screens: [...controller.screens],
        modulations: [...controller.modulations],
      };
      if (isOrdinaryRgb(config)) {
        let map: number | undefined;
        try {
          map = await controller.readTopologyVirtualMap(error.req.destination);
        } catch (mapError) {
          if (!(mapError instanceof TimeoutError || mapError instanceof ResponseError))
            throw mapError;
        }
        debug('SCR extended virtual map at sender %d: %s', error.req.destination, map);
        if (map === 0) return { config, storedOnly: true };
      }
    }
    return { warning: incompleteRead, storedOnly: true };
  }
}

function assertOrdinaryRgb(current: ScrConfig, target: ScrConfig) {
  if (
    !isOrdinaryRgb(current) ||
    !isOrdinaryRgb(target) ||
    target.screens.some(screen => screen.VirtualModeParams)
  ) {
    throw new Error(
      'Расширенный виртуальный режим недоступен. Можно применить только обычные RGB-схемы.',
    );
  }
}

function inspectFile(bytes: Buffer, filename: string) {
  if (extname(filename).toLowerCase() !== '.scr') throw new TypeError('Выберите файл NovaLCT .scr');
  const target = decodeScreenConfig(bytes);
  const targetSummary = summarize(target.screens);
  if (!targetSummary.screens.length || targetSummary.screens.some(screen => !screen.cards)) {
    throw new TypeError('В SCR нет схемы экрана с принимающими картами');
  }
  return { target, targetSummary };
}

async function prepare(
  controller: ScreenConfigurator,
  read: TopologyRead & { config: ScrConfig },
  target: ScrConfig,
  targetSummary: ClassicTopologySummary,
) {
  const { config: current, storedOnly, warning } = read;
  const key = hardwareKey(controller);
  if (!key) throw new Error('Не удалось определить аппаратный идентификатор контроллера');
  const backup = getBackups()[key] ?? encodeBackup(current, storedOnly);
  const { topology: baseline } = readBackup(backup);
  if (storedOnly) {
    assertOrdinaryRgb(current, target);
    assertOrdinaryRgb(current, baseline);
  }
  // The SDK validates these same SCR routes against the discovered port count. It separately
  // checks model defaults, distributor support and any ports referenced by sender redundancy.
  for (const { sender, port } of targetSummary.targets) {
    const portCount = controller.devices[sender]?.portCount;
    if (portCount && port >= portCount) {
      throw new RangeError(
        `В SCR указан порт ${port + 1} контроллера ${sender + 1}. Доступно портов: ${portCount}.`,
      );
    }
  }
  await controller.preflightOscfgRestore(archive(target), restoreOptions);
  await controller.preflightOscfgRestore(archive(baseline), restoreOptions);
  const baselineSummary = summarize(baseline.screens);
  const currentSummary = summarize(current.screens);
  assertSameSenders(baselineSummary, targetSummary);
  assertSameSenders(currentSummary, targetSummary);
  const warnings: string[] = warning ? [warning] : [];
  if (!isDeepStrictEqual(describeTopology(current.screens), describeTopology(target.screens))) {
    warnings.push('Сохранённая топология экрана будет заменена.');
  }
  if (!isDeepStrictEqual(currentSummary.targets, targetSummary.targets)) {
    warnings.push(
      'Меняются адреса карт. При загрузке и восстановлении в картах за пределами выбранной схемы могут остаться прежние параметры.',
    );
  }
  return { key, backup, warnings };
}

async function writeAndVerify(
  controller: TopologyController,
  key: string,
  config: ScrConfig,
  assertCurrent?: () => void,
) {
  const expected = describeTopology(config.screens);
  assertCurrent?.();
  await controller.restoreOscfg(archive(config), restoreOptions);
  const { config: current, warning, storedOnly } = await readTopology(controller);
  assertCurrent?.();
  if (!current) throw new Error(warning);
  if (storedOnly) assertOrdinaryRgb(current, config);
  if (hardwareKey(controller) !== key) throw new Error('Состав контроллеров изменился');
  if (!isDeepStrictEqual(describeTopology(current.screens), expected)) {
    throw new Error('Сохранённая топология отличается от ожидаемой после записи');
  }
  return { config: current, warning };
}

function topologyState(
  controller: TopologyController,
  config: ScrConfig | undefined,
  warning?: string,
): ClassicTopologyState {
  const current = summarize(config?.screens ?? controller.screens);
  const key = hardwareKey(controller);
  const backup = key && getBackups()[key];
  let preview: ClassicTopologyState['backup'];
  if (backup) {
    try {
      const { topology, createdAt } = readBackup(backup);
      preview = { layout: summarize(topology.screens), createdAt };
    } catch {
      return {
        current,
        backupAvailable: false,
        canWriteTopology: false,
        warning: 'Не удалось прочитать резервную копию схемы.',
      };
    }
  }
  return {
    current,
    revision: config && key ? topologyRevision(key, config, backup) : undefined,
    backupAvailable: Boolean(backup),
    backup: preview,
    warning:
      warning ?? (!key ? 'Не удалось определить аппаратный идентификатор контроллера' : undefined),
    ...(config && key ? {} : { canWriteTopology: false }),
  };
}

export async function readClassicTopology(
  controller: TopologyController,
): Promise<ClassicTopologyState> {
  const { config, warning } = await readTopology(controller);
  return topologyState(controller, config, warning);
}

export async function readClassicSnapshot(
  controller: TopologyController,
  expectedRevision: string,
) {
  const { config, warning } = await readTopology(controller);
  if (!config) throw new Error(warning);
  assertRevision(controller, config, expectedRevision);
  return { config, targets: summarize(config.screens).targets };
}

export async function exportClassicTopology(
  controller: TopologyController,
  expectedRevision: string,
) {
  const { config } = await readClassicSnapshot(controller, expectedRevision);
  const bytes = encodeCheckedScr(config);
  if (bytes.length > MAX_CLASSIC_FILE_BYTES)
    throw new RangeError('Размер SCR превышает допустимый');
  return { content: bytes.toString('base64') };
}

export async function inspectClassicTopology(
  controller: TopologyController,
  bytes: Buffer,
  filename: string,
): Promise<ClassicTopologyInspection> {
  const { target, targetSummary } = inspectFile(bytes, filename);
  const read = await readTopology(controller);
  if (!read.config) {
    return {
      target: targetSummary,
      warnings: [incompleteRead, 'Проверка совместимости файла с оборудованием ещё не выполнена.'],
      canApply: false,
    };
  }
  try {
    const { key, warnings } = await prepare(
      controller,
      { ...read, config: read.config },
      target,
      targetSummary,
    );
    const sourceRevision = topologyRevision(key, read.config, getBackups()[key]);
    return { target: targetSummary, warnings, sourceRevision };
  } catch (error) {
    return {
      target: targetSummary,
      warnings: [
        ...(read.warning ? [read.warning] : []),
        error instanceof Error ? error.message : String(error),
      ],
      canApply: false,
    };
  }
}

export async function applyClassicTopology(
  controller: TopologyController,
  bytes: Buffer,
  filename: string,
  expectedRevision: string,
  assertCurrent?: () => void,
): Promise<ClassicTopologyState> {
  const { target, targetSummary } = inspectFile(bytes, filename);
  const read = await readTopology(controller);
  if (!read.config) throw new Error(read.warning);
  assertRevision(controller, read.config, expectedRevision);
  const { key, backup } = await prepare(
    controller,
    { ...read, config: read.config },
    target,
    targetSummary,
  );
  assertCurrent?.();
  const backups = getBackups();
  if (!backups[key]) localConfig.set('classicTopologyBackups', { ...backups, [key]: backup });
  const result = await writeAndVerify(controller, key, target, assertCurrent);
  return topologyState(controller, result.config, result.warning ?? read.warning);
}

export async function restoreClassicTopology(
  controller: TopologyController,
  expectedRevision: string,
  assertCurrent?: () => void,
): Promise<ClassicTopologyState> {
  const read = await readTopology(controller);
  if (!read.config) throw new Error(read.warning);
  const key = assertRevision(controller, read.config, expectedRevision);
  const backup = getBackups()[key];
  if (!backup) throw new Error('Резервная копия для этого контроллера отсутствует');
  const { topology: baseline, storedOnly } = readBackup(backup);
  if (read.storedOnly || storedOnly) assertOrdinaryRgb(read.config, baseline);
  assertSameSenders(summarize(baseline.screens), summarize(read.config.screens));
  const result = await writeAndVerify(controller, key, baseline, assertCurrent);
  const { [key]: _removed, ...backups } = getBackups();
  localConfig.set('classicTopologyBackups', backups);
  return topologyState(controller, result.config, result.warning ?? read.warning);
}
