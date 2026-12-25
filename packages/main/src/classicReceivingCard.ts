import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

import AddressMapping from '@novastar/native/AddressMapping';
import { ChipTypeEnum } from '@novastar/native/ChipType';
import CommandTimeOut from '@novastar/native/CommandTimeOut';
import SystemAddress from '@novastar/native/SystemAddress';
import createGetScanerFunctionTable from '@novastar/native/api/GetScanerFunctionTable';
import createReadScanCardModle from '@novastar/native/api/ReadScanCardModle';
import {
  decodeNcpConfig,
  decodeOscfg,
  decodeReceivingCardConfig,
  encodeOscfg,
  getReceivingCardParameters,
  type NcpCabinetConfig,
  type NcpSendOptions,
  type ReceivingCardConfig,
  type ScreenConfigurator,
  type SendParam,
} from '@novastar/screen';

import {
  type ClassicConfigurationExport,
  MAX_CLASSIC_FILE_BYTES,
} from '/@common/classicConfiguration';
import {
  canStartMeasurement,
  type ClassicEthernetCard,
  type ClassicEthernetReport,
} from '/@common/classicEthernet';
import { classicCardKey as targetKey } from '/@common/classicReceivingCard';
import type {
  ClassicCardApplyResult,
  ClassicCardFlashOperation,
  ClassicCardInspection,
  ClassicCardProgress,
  ClassicCardTarget,
} from '/@common/classicReceivingCard';
import type { ClassicTopologyState } from '/@common/classicTopology';
import { formatReceivingCardModel } from '/@common/receivingCardModel';
import { invalidateScreenCheck } from './novastarScreenCheck';
import type { TaurusLayout } from './taurusLayout';

import {
  assertSameScrLayout,
  ClassicTopologyChangedError,
  readClassicSnapshot,
  readClassicTopology,
} from './classicTopology';

const flashRegisters = {
  ParameterStore2SpiFlashAddr: 'store',
  CoefficientStore2SpiFlashAddr: 'store',
  CoefficientStore2IIcFlashAddr: 'store',
  RecoveryCoefficientStore2SpiFlashAddr: 'store',
  CoefficientInSpiFlashEraseAddr: 'erase',
  CoefficientInIIcFlashEraseAddr: 'erase',
  BrightDarkLineCoefsInSpiFlashEraseAddr: 'erase',
  ScannerSdramToSlaveFlash: 'store',
  SdramToSlave_addr: 'store',
  TempretureCoefficientStore2SpiFlash_addr: 'store',
  SaveScannerFontLibAddr: 'store',
} as const;

const flashCommands = Object.entries(flashRegisters).map(([register, kind]) => ({
  register,
  kind,
  address: Number(AddressMapping[register as keyof typeof flashRegisters]),
}));

// NovaLCT sends these commands at the named register address (for example
// TGProtocolParser.SetParameterStore2SpiFlash). A matching byte inside a table write is table
// data. A direct write with a zero argument is still a command.
function embeddedFlashOperations(parameters: SendParam[]): ClassicCardFlashOperation[] {
  return parameters.flatMap(({ address, data }, record) =>
    flashCommands
      .filter(command => command.address === address)
      .map(command => ({ ...command, record, value: data.subarray(0, 1).toString('hex') })),
  );
}

type ParsedCardFile =
  | {
      format: 'rcfgx' | 'oscfg';
      profiles: readonly {
        config: ReceivingCardConfig;
        filename: string;
        targets?: ClassicCardTarget[];
      }[];
    }
  | { format: 'ncp'; cabinets: NcpCabinetConfig[] };

export type ClassicCardController = ScreenConfigurator & {
  sendClassicNcp?(
    cabinet: NcpCabinetConfig,
    target: ClassicCardTarget,
    options?: NcpSendOptions,
  ): Promise<void>;
};

async function parseCardFile(bytes: Buffer, filename: string): Promise<ParsedCardFile> {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_CLASSIC_FILE_BYTES)
    throw new RangeError(
      `Размер файла параметров карты должен быть от 1 байта до ${MAX_CLASSIC_FILE_BYTES / 1024 / 1024} МБ`,
    );
  switch (path.extname(filename).toLowerCase()) {
    case '.rcfgx':
      return {
        format: 'rcfgx',
        profiles: [{ filename: path.basename(filename), config: decodeReceivingCardConfig(bytes) }],
      };
    case '.oscfg': {
      const { receivingCards, readFailures } = decodeOscfg(bytes);
      if (readFailures.length)
        throw new TypeError(
          'Неполная копия OSCFG. При создании архива не удалось прочитать все карты.',
        );
      if (!receivingCards.length) throw new TypeError('В OSCFG нет параметров приёмных карт');
      return {
        format: 'oscfg',
        profiles: receivingCards.map(({ filename, config, targets }) => ({
          filename,
          config,
          targets: validateTargets([...targets]),
        })),
      };
    }
    case '.ncp': {
      const { cabinets } = await decodeNcpConfig(bytes);
      if (!cabinets.length) throw new TypeError('NCP не содержит конфигураций кабинетов');
      return { format: 'ncp', cabinets };
    }
    default:
      throw new TypeError('Выберите файл .rcfgx, .ncp или .oscfg');
  }
}

function validateParameters(parameters: SendParam[]): void {
  if (parameters.length === 0) throw new TypeError('В файле нет параметров для записи');
  for (const { address, data } of parameters) {
    const end = address + data.length;
    if (!Number.isInteger(address) || address < 0 || !data.length || end > 0x1_0000_0000)
      throw new RangeError('Недопустимый диапазон регистров в файле параметров');
  }
}

function rcfgxParameters(config: ReceivingCardConfig): SendParam[] {
  const skippedAddresses: readonly number[] = [
    AddressMapping.ScanCardFunctionAddr,
    AddressMapping.RcfgxKillModeAddr,
  ];
  const parameters = getReceivingCardParameters(config).filter(
    ({ address, data }) => data.length > 0 && !skippedAddresses.includes(address),
  );
  validateParameters(parameters);
  if (embeddedFlashOperations(parameters).length)
    throw new TypeError('Файл параметров содержит команду записи или стирания флеш-памяти');
  return parameters;
}

function ncpModelId({ baseInfo, firmware }: NcpCabinetConfig): number | undefined {
  // The NCP cabinet uses a hexadecimal moduleID ("4802" for A10s Pro).
  // Config.xml in the optional firmware archive uses the decimal ModuleID (18434).
  const raw = baseInfo.moduleID;
  const cabinetId =
    typeof raw === 'string' && /^(?:0x)?[\da-f]{4}$/i.test(raw.trim())
      ? Number.parseInt(raw, 16)
      : typeof raw === 'number' && Number.isInteger(raw)
        ? raw
        : undefined;
  const firmwareId = firmware?.info.modelId;
  if (cabinetId && firmwareId && cabinetId !== firmwareId)
    throw new TypeError('В NCP указаны разные модели карты для кабинета и прошивки');
  const id = cabinetId || firmwareId;
  return id && id > 0 && id < 0xffff ? id : undefined;
}

export async function inspectClassicReceivingCard(
  bytes: Buffer,
  filename: string,
): Promise<ClassicCardInspection> {
  const file = await parseCardFile(bytes, filename);
  if (file.format !== 'ncp') {
    const cabinets = file.profiles.map(({ config, filename: name, targets }, index) => {
      const parameters = rcfgxParameters(config);
      const { Width: width, Height: height, StandardLedModuleProp: module } = config.property;
      const chip = module?.DriverChipType;
      const chipName =
        chip === undefined || chip === ChipTypeEnum.Unknown
          ? undefined
          : ChipTypeEnum[chip]?.replace(/^Chip_/, '');
      const size = width > 0 && height > 0 ? `${width} × ${height} px` : undefined;
      const model = [chipName, size].filter(Boolean).join(', ') || undefined;
      return {
        index,
        name,
        model,
        parameterCount: parameters.length,
        ...(targets ? { targets } : {}),
      };
    });
    return { format: file.format, cabinets };
  }
  const cabinets: ClassicCardInspection['cabinets'] = [];
  let firstError: unknown;
  file.cabinets.forEach((cabinet, index) => {
    const { name, baseInfo, parameters } = cabinet;
    let modelId: number | undefined;
    try {
      validateParameters(parameters);
      modelId = ncpModelId(cabinet);
    } catch (error) {
      firstError ??= error;
      return;
    }
    const model = baseInfo.cardModel;
    const flashOperations = embeddedFlashOperations(parameters);
    cabinets.push({
      index,
      name,
      model: typeof model === 'string' && model ? model : undefined,
      modelId: modelId ?? null,
      parameterCount: parameters.length,
      ...(flashOperations.length ? { flashOperations } : {}),
    });
  });
  if (!cabinets.length) {
    throw new Error(`В NCP нет кабинетов с параметрами для записи: ${describeError(firstError)}`, {
      cause: firstError,
    });
  }
  return { format: file.format, cabinets };
}

export const targetLabel = ({ sender, port, receivingCard }: ClassicCardTarget): string =>
  `${sender + 1}/${port + 1}/${receivingCard + 1}`;

export function validateTargets(targets: ClassicCardTarget[]): ClassicCardTarget[] {
  if (!Array.isArray(targets) || !targets.length)
    throw new RangeError('Выберите принимающие карты');
  const limit: ClassicCardTarget = {
    sender: SystemAddress.SENDER_BROADCAST_ADDRESS,
    port: SystemAddress.PORT_BROADCAST_ADDRESS,
    receivingCard: SystemAddress.SCANBOARD_BROADCAST_ADDRESS,
  };
  const names = ['sender', 'port', 'receivingCard'] as const;
  const selected = new Map<string, ClassicCardTarget>();
  for (const target of targets) {
    if (
      !target ||
      names.some(
        name => !Number.isInteger(target[name]) || target[name] < 0 || target[name] >= limit[name],
      )
    )
      throw new RangeError('Недопустимый адрес принимающей карты');
    const { sender, port, receivingCard } = target;
    selected.set(targetKey(target), { sender, port, receivingCard });
  }
  return [...selected.values()];
}

async function checkRcfgxSupport(
  controller: ScreenConfigurator,
  { sender, port, receivingCard }: ClassicCardTarget,
): Promise<void> {
  const request = createGetScanerFunctionTable(sender, port, receivingCard);
  request.timeout = CommandTimeOut.SENDER_READSCANNERINFO_TIMEOUT;
  const { data } = await controller.session.connection.send(request);
  if (data.length !== Number(AddressMapping.ScannerFunctionTableOccupancy))
    throw new Error('Неполный ответ с возможностями принимающей карты');
  // ScannerFunctionListInfo.GetScanBdFunctionInfoFromBytes uses bit 4 of NcpIsolateAddr.
  const ncpFlagOffset = AddressMapping.NcpIsolateAddr - AddressMapping.ScannerFunctionTableAddr;
  if ((data[ncpFlagOffset] & 16) !== 0)
    throw new Error('Принимающая карта поддерживает только файлы NCP');
}

async function checkNcpTarget(
  controller: ScreenConfigurator,
  { sender, port, receivingCard }: ClassicCardTarget,
  expected: number | undefined,
) {
  const request = createReadScanCardModle(sender, port, receivingCard);
  request.timeout = CommandTimeOut.SENDER_READSCANNERINFO_TIMEOUT;
  const { data } = await controller.session.connection.send(request);
  if (data.length !== Number(AddressMapping.ScanCardModleOccupancy))
    throw new Error('Неполный ответ при чтении модели приёмной карты');
  const actual = data.readUInt16LE();
  if (!actual || actual === 0xffff) throw new Error('Не удалось определить модель приёмной карты');
  if (expected !== undefined && actual !== expected)
    throw new Error(
      `Модель карты ${formatReceivingCardModel(actual)} не соответствует модели ${formatReceivingCardModel(expected)} в NCP`,
    );
}

export const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export class RcfgxCompatibilityError extends Error {
  constructor(
    readonly warnings: string[],
    readonly confirmation: string,
  ) {
    super(`Проверьте совместимость RCFGX. ${warnings[0]}`);
  }
}

const chipName = (type: ChipTypeEnum) => ChipTypeEnum[type]?.replace(/^Chip_/, '') ?? type;

const pendingSaves = new WeakMap<
  object,
  {
    token: string;
    revision: string;
    selected: ClassicCardTarget[];
    config: ReceivingCardConfig;
  }
>();

export function progressReporter(
  total: number,
  onProgress?: (progress: ClassicCardProgress) => void,
) {
  return (phase: ClassicCardProgress['phase'], index: number, fraction = 0) => {
    onProgress?.({
      phase,
      card: index + 1,
      total,
      percent: Math.floor(((index + fraction) * 100) / total),
    });
  };
}

const tableNames = new Map<number, string>([
  [AddressMapping.LowGrayCodeTableAddr, 'LowGrayCode'],
  [AddressMapping.NewOETableAddr, 'NewOE'],
]);

async function probeEthernet(
  controller: ScreenConfigurator,
  target: ClassicCardTarget,
): Promise<ClassicEthernetCard> {
  const { status, bitErrors } = await controller.diagnoseReceivingCard(target, { bitErrors: true });
  return { target, status: status.outcome, bitErrors };
}

export async function diagnoseClassicEthernet(
  controller: ScreenConfigurator,
  assertCurrent: () => void,
  onProgress?: (progress: ClassicCardProgress) => void,
  topology?: Pick<ClassicTopologyState, 'current' | 'revision'>,
): Promise<ClassicEthernetReport> {
  const { current, revision } = topology ?? (await readClassicTopology(controller));
  if (!current.targets.length) return { cards: [] };
  const targets = validateTargets(current.targets);
  const report = progressReporter(targets.length, onProgress);
  const cards: ClassicEthernetCard[] = [];
  for (const [index, target] of targets.entries()) {
    assertCurrent();
    report('read', index);
    cards.push(await probeEthernet(controller, target));
    report('read', index, 1);
  }
  assertCurrent();
  return { revision, cards, screens: current.screens };
}

export async function startClassicEthernetMeasurement(
  controller: ScreenConfigurator,
  revision: string,
  targets: ClassicCardTarget[],
  assertCurrent: () => void,
  onProgress?: (progress: ClassicCardProgress) => void,
  topology?: Pick<ClassicTopologyState, 'current' | 'revision'>,
) {
  const selected = validateTargets(targets);
  if (topology && topology.revision !== revision) throw new ClassicTopologyChangedError();
  const snapshot = topology?.current ?? (await readClassicSnapshot(controller, revision));
  const available = new Set(snapshot.targets.map(targetKey));
  const report = progressReporter(selected.length, onProgress);
  for (const [index, target] of selected.entries()) {
    assertCurrent();
    report('check', index);
    if (!available.has(targetKey(target)))
      throw new RangeError(`Карты ${targetLabel(target)} нет в схеме`);
    if (!canStartMeasurement(await probeEthernet(controller, target)))
      throw new Error(`Карта ${targetLabel(target)} недоступна для замера. Счётчики не сброшены.`);
  }
  // A disconnect during the last probe still precedes every reset command.
  assertCurrent();
  invalidateScreenCheck(controller);
  let started = 0;
  for (const target of selected) {
    try {
      if (started) assertCurrent();
      report('write', started);
      await controller.startBitErrorMeasurement(target);
      report('write', started, 1);
      started++;
    } catch (error) {
      throw new Error(
        `Карта ${targetLabel(target)} — запуск не подтверждён. Счётчик мог сброситься. Подтверждено ${started} из ${selected.length}. Проверьте связь.`,
        { cause: error },
      );
    }
  }
  return { started };
}

export async function exportClassicCardBackup(
  controller: ScreenConfigurator,
  expectedRevision: string,
  assertCurrent: () => void,
  onProgress?: (progress: ClassicCardProgress) => void,
  taurus?: TaurusLayout,
): Promise<ClassicConfigurationExport> {
  taurus?.check(expectedRevision);
  const { config: screen, targets } = taurus
    ? { config: taurus.scr(), targets: taurus.state.current.targets }
    : await readClassicSnapshot(controller, expectedRevision);
  if (!targets.length) throw new Error('В текущей схеме нет приёмных карт');
  const selected = validateTargets(targets);
  const report = progressReporter(selected.length, onProgress);
  const omittedTables: NonNullable<ClassicConfigurationExport['omittedTables']> = [];
  // Use the controller queue for each card. A failed read must never produce a partial backup.
  const groups = new Map<
    string,
    {
      filename: string;
      targets: ClassicCardTarget[];
      config: ReceivingCardConfig;
    }
  >();
  for (const [index, target] of selected.entries()) {
    assertCurrent();
    report('read', index);
    try {
      const config = await controller.readReceivingCardConfig(target);
      rcfgxParameters(config);
      if (config.echoedRegisters?.length) {
        omittedTables.push({
          target,
          tables: config.echoedRegisters.map(
            address => tableNames.get(address) ?? `0x${address.toString(16)}`,
          ),
        });
      }
      const binary = config.binary;
      if (!binary) throw new Error('Нет параметров RCCB');
      const hash = createHash('sha256')
        .update(binary)
        .update(JSON.stringify(config.property))
        .digest('hex');
      const group = groups.get(hash);
      if (group) group.targets.push(target);
      else
        groups.set(hash, {
          filename: `${target.sender}_${target.port}_${target.receivingCard}.rcfgx`,
          targets: [target],
          config,
        });
    } catch (error) {
      throw new Error(
        `Карта ${targetLabel(target)} — ${describeError(error)}. Резервная копия не создана.`,
        { cause: error },
      );
    }
    report('read', index, 1);
  }
  assertCurrent();
  // A full backup can take minutes. Verify the same physical layout again.
  if (taurus) await taurus.recheck();
  else await readClassicSnapshot(controller, expectedRevision);
  assertCurrent();
  const bytes = encodeOscfg({ screen, receivingCards: [...groups.values()], readFailures: [] });
  if (bytes.length > MAX_CLASSIC_FILE_BYTES)
    throw new RangeError('Размер OSCFG превышает допустимый');
  const backup = decodeOscfg(bytes);
  assertSameScrLayout(screen, backup.screen);
  const saved = new Map(backup.receivingCards.map(group => [group.filename, group]));
  for (const { filename, targets: mapped, config } of groups.values()) {
    const restored = saved.get(filename);
    const binary = config.binary;
    if (
      !binary ||
      !restored?.config.binary?.equals(binary) ||
      restored.targets.map(targetKey).sort().join(',') !== mapped.map(targetKey).sort().join(',')
    )
      throw new Error('Не удалось проверить параметры и адреса карт в OSCFG');
  }
  return { content: bytes.toString('base64'), ...(omittedTables.length ? { omittedTables } : {}) };
}

async function verifyApplied(
  controller: ClassicCardController,
  target: ClassicCardTarget,
  config: ReceivingCardConfig,
) {
  const verification = await controller.verifyReceivingCardConfig(target, config);
  if (verification.status === 'mismatch') {
    const field = verification.comparisons.find(item => item.status === 'mismatch')?.field;
    throw new Error(
      field ? `значение ${field} отличается от файла` : 'параметры отличаются от файла',
    );
  }
  if (
    !verification.comparisons.length ||
    verification.skipped.some(item => item.reason === 'read-failed')
  )
    throw new Error('не удалось прочитать параметры для проверки');
  return verification.status === 'incomplete';
}

async function saveSelected(
  controller: ClassicCardController,
  selected: ClassicCardTarget[],
  assertCurrent: () => void,
  report: ReturnType<typeof progressReporter>,
) {
  let saved = 0;
  for (const target of selected) {
    try {
      assertCurrent();
      report('save', saved);
      await controller.persistReceivingCardConfig(target);
      report('save', saved, 1);
      saved += 1;
      assertCurrent();
    } catch (error) {
      throw new Error(
        `Сохранение карты ${targetLabel(target)}: ${describeError(error)}. Запись параметров завершена на всех картах. Сохранено во флеш-память: ${saved} из ${selected.length}.`,
        { cause: error },
      );
    }
  }
}

export async function saveAppliedClassicCards(
  controller: ClassicCardController,
  token: string,
  assertCurrent: () => void,
  onProgress?: (progress: ClassicCardProgress) => void,
  taurus?: TaurusLayout,
): Promise<ClassicCardApplyResult> {
  const owner = taurus?.owner ?? controller;
  const pending = pendingSaves.get(owner);
  if (!pending || pending.token !== token)
    throw new Error('Параметры для сохранения устарели. Примените RCFGX заново.');
  const { selected, config, revision } = pending;
  const report = progressReporter(selected.length, onProgress);
  assertCurrent();
  if ((taurus?.state ?? (await readClassicTopology(controller))).revision !== revision)
    throw new Error('Топология изменилась. Проверьте карты и примените RCFGX заново.');
  for (const [index, target] of selected.entries()) {
    assertCurrent();
    report('check', index);
    try {
      await checkRcfgxSupport(controller, target);
      assertCurrent();
      await verifyApplied(controller, target, config);
    } catch (error) {
      throw new Error(
        `Карта ${targetLabel(target)} — ${describeError(error)}. Ничего не сохранено.`,
        { cause: error },
      );
    }
  }
  assertCurrent();
  if (taurus) await taurus.recheck();
  pendingSaves.delete(owner);
  await saveSelected(controller, selected, assertCurrent, report);
  return { message: `Команда сохранения подтверждена на всех картах (${selected.length}).` };
}

export async function applyClassicReceivingCard(
  controller: ClassicCardController,
  bytes: Buffer,
  filename: string,
  cabinetIndex: number,
  targets: ClassicCardTarget[],
  persist: boolean,
  {
    assertCurrent = () => {},
    confirmEmbeddedFlash = false,
    compatibilityConfirmation,
    onProgress,
    taurus,
  }: {
    assertCurrent?: () => void;
    confirmEmbeddedFlash?: boolean;
    compatibilityConfirmation?: string;
    taurus?: TaurusLayout;
    onProgress?: (progress: ClassicCardProgress) => void;
  } = {},
): Promise<ClassicCardApplyResult> {
  const selected = validateTargets(targets);
  const report = progressReporter(selected.length, onProgress);
  const file = await parseCardFile(bytes, filename);
  if (!Number.isInteger(cabinetIndex) || cabinetIndex < 0)
    throw new RangeError('Недопустимый индекс конфигурации кабинета');
  let configuration: { config: ReceivingCardConfig } | { cabinet: NcpCabinetConfig };
  if (file.format !== 'ncp') {
    const profile = file.profiles[cabinetIndex];
    if (!profile) throw new RangeError('Конфигурация кабинета не найдена');
    if (file.format === 'oscfg') {
      // Only restore the embedded RCFGX. The SCR and sender configuration must stay untouched.
      const mapped = new Set(profile.targets?.map(targetKey));
      if (selected.some(target => !mapped.has(targetKey(target))))
        throw new RangeError('В OSCFG выбранный профиль не назначен этой карте');
    }
    rcfgxParameters(profile.config);
    configuration = { config: profile.config };
  } else {
    if (taurus || !controller.sendClassicNcp)
      throw new TypeError('Для NCP используйте команду записи Taurus');
    const cabinet = file.cabinets[cabinetIndex];
    if (!cabinet) throw new RangeError('Конфигурация кабинета не найдена');
    if (persist) throw new TypeError('Сохранение во флеш-память доступно для RCFGX');
    validateParameters(cabinet.parameters);
    if (embeddedFlashOperations(cabinet.parameters).length && confirmEmbeddedFlash !== true)
      throw new TypeError('Подтвердите встроенные команды записи или стирания флеш-памяти из NCP');
    configuration = { cabinet };
  }

  assertCurrent();
  const { current, revision } = taurus?.state ?? (await readClassicTopology(controller));
  assertCurrent();
  const available = new Set(current.targets.map(targetKey));
  for (const target of selected) {
    if (!available.has(targetKey(target)))
      throw new RangeError(`Карты ${targetLabel(target)} нет в текущей топологии`);
  }

  // NCP can persist settings on the very first card. Probe every address before any write.
  const expectedModel = 'cabinet' in configuration ? ncpModelId(configuration.cabinet) : undefined;
  const warnings: string[] = [];
  const areas = new Map(
    current.screens.flatMap(screen => (screen.cabinets ?? []).map(c => [targetKey(c), c] as const)),
  );
  for (const [index, target] of selected.entries()) {
    try {
      assertCurrent();
      report('check', index);
      if ('config' in configuration) {
        await checkRcfgxSupport(controller, target);
        assertCurrent();
        const area = areas.get(targetKey(target));
        const {
          Width: width,
          Height: height,
          StandardLedModuleProp: module,
        } = configuration.config.property;
        const differences = [];
        if (area && width > 0 && height > 0 && (width !== area.width || height !== area.height))
          differences.push(`в схеме ${area.width}×${area.height}, в файле ${width}×${height}`);
        const expected = module?.DriverChipType;
        if (
          file.format === 'oscfg' &&
          (expected === undefined || expected === ChipTypeEnum.Unknown)
        )
          throw new Error('В OSCFG не указан драйвер карты');
        if (expected !== undefined && expected !== ChipTypeEnum.Unknown) {
          // Use the SDK decoder for extended driver IDs and chip subtypes. Ordinary
          // parameter differences are expected until this file has been applied.
          const { observedDriverChipType: actual } = await controller.verifyReceivingCardConfig(
            target,
            configuration.config,
          );
          if (file.format === 'oscfg' && actual !== expected)
            throw new Error('Не удалось подтвердить совпадение драйвера карты с копией OSCFG');
          if (actual !== undefined && actual !== ChipTypeEnum.Unknown && actual !== expected)
            differences.push(`драйвер карты ${chipName(actual)}, в файле ${chipName(expected)}`);
        }
        if (differences.length)
          warnings.push(`Карта ${targetLabel(target)} — ${differences.join(', ')}.`);
      } else await checkNcpTarget(controller, target, expectedModel);
      assertCurrent();
    } catch (error) {
      throw new Error(
        `Проверка карты ${targetLabel(target)}: ${describeError(error)}. Запись не начата.`,
        {
          cause: error,
        },
      );
    }
  }

  if (warnings.length) {
    const confirmation = createHash('sha256')
      .update(bytes)
      .update(JSON.stringify({ cabinetIndex, selected, persist, warnings }))
      .digest('hex');
    if (compatibilityConfirmation !== confirmation)
      throw new RcfgxCompatibilityError(warnings, confirmation);
  }

  if (taurus) await taurus.recheck();
  const owner = taurus?.owner ?? controller;
  pendingSaves.delete(owner);
  let completed = 0;
  let incomplete = 0;
  for (const target of selected) {
    let writtenBytes = 0;
    try {
      assertCurrent();
      report('write', completed);
      if ('config' in configuration) {
        await controller.applyReceivingCardConfig(target, configuration.config);
        assertCurrent();
        if (await verifyApplied(controller, target, configuration.config)) incomplete += 1;
      } else {
        if (!controller.sendClassicNcp) throw new Error('Запись NCP недоступна');
        await controller.sendClassicNcp(configuration.cabinet, target, {
          onProgress: progress => {
            writtenBytes = progress.completedBytes;
            if (progress.totalBytes)
              report('write', completed, Math.min(0.99, writtenBytes / progress.totalBytes));
          },
        });
      }
      report('write', completed, 1);
      completed += 1;
      assertCurrent();
    } catch (error) {
      const progress = writtenBytes ? ` Подтверждено байт на этой карте: ${writtenBytes}.` : '';
      throw new Error(
        `Карта ${targetLabel(target)}: ${describeError(error)}. Завершено карт: ${completed} из ${selected.length}.${progress} Параметры этой карты могли измениться.`,
        { cause: error },
      );
    }
  }

  let saveToken: string | undefined;
  if (persist) await saveSelected(controller, selected, assertCurrent, report);
  else if ('config' in configuration && revision) {
    saveToken = randomUUID();
    pendingSaves.set(owner, {
      token: saveToken,
      revision,
      selected,
      config: configuration.config,
    });
  }

  const verification = incomplete
    ? ` Совпали доступные для сравнения параметры на ${incomplete} картах.`
    : '';
  const saving = persist ? ' Карты подтвердили сохранение во флеш-память.' : '';
  return {
    saveToken,
    message: `Параметры переданы на выбранные карты (${completed}).${verification}${saving}`,
  };
}
