import AddressMapping from '@novastar/native/AddressMapping';
import { ChipTypeEnum } from '@novastar/native/ChipType';
import type * as screenSdk from '@novastar/screen';
import type { NcpSendOptions } from '@novastar/screen';
import type { ClassicCardProgress } from '/@common/classicReceivingCard';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applyClassicReceivingCard,
  exportClassicCardBackup,
  inspectClassicReceivingCard,
  RcfgxCompatibilityError,
  saveAppliedClassicCards,
} from '../src/classicReceivingCard';
import type { TaurusLayout } from '../src/taurusLayout';

const mocks = vi.hoisted(() => ({
  decodeNcp: vi.fn(),
  decodeRcfgx: vi.fn(),
  getParameters: vi.fn(),
  readTopology: vi.fn(),
  snapshot: vi.fn(),
  encodeOscfg: vi.fn<typeof screenSdk.encodeOscfg>(),
  decodeOscfg: vi.fn(),
}));
vi.mock('@novastar/screen', async importOriginal => ({
  ...(await importOriginal<typeof screenSdk>()),
  decodeNcpConfig: mocks.decodeNcp,
  decodeReceivingCardConfig: mocks.decodeRcfgx,
  getReceivingCardParameters: mocks.getParameters,
  encodeOscfg: mocks.encodeOscfg,
  decodeOscfg: mocks.decodeOscfg,
}));
vi.mock('../src/classicTopology', () => ({
  readClassicTopology: mocks.readTopology,
  readClassicSnapshot: mocks.snapshot,
  assertSameScrLayout: vi.fn(),
}));

const first = { sender: 0, port: 0, receivingCard: 0 };
const second = { sender: 1, port: 1, receivingCard: 2 };
const bytes = Buffer.from('archive');
const parameter = {
  address: AddressMapping.GlobalBrightnessAddr,
  data: Buffer.from([254]),
  delay: 0,
  pollingTime: 0,
  pollingWaitTime: 0,
};
const rccb = {
  property: {
    Width: 320,
    Height: 120,
    StandardLedModuleProp: { DriverChipType: ChipTypeEnum.Chip_ICN2053 },
  },
};
const cabinet = {
  name: 'Cabinet',
  baseInfo: { cardModel: 'Model' },
  binary: bytes,
  parameters: [parameter],
};
const matched = { status: 'match', comparisons: [{}], skipped: [] };

function fixture() {
  const hardware = {
    onProgress: vi.fn<(value: ClassicCardProgress) => void>(),
    session: {
      connection: {
        send: vi.fn(
          ({
            tag,
          }: {
            tag: string;
            address: number;
            length: number;
            destination: number;
            port: number;
            rcvIndex: number;
          }) =>
            Promise.resolve({
              data:
                tag === 'ReadScanCardModle'
                  ? Buffer.from([0x02, 0x48])
                  : Buffer.alloc(AddressMapping.ScannerFunctionTableOccupancy),
            }),
        ),
      },
    },
    applyReceivingCardConfig: vi.fn().mockResolvedValue(undefined),
    verifyReceivingCardConfig: vi.fn().mockResolvedValue(matched),
    persistReceivingCardConfig: vi.fn().mockResolvedValue(undefined),
    sendClassicNcp: vi
      .fn<(cfg: typeof cabinet, target: typeof first, options: NcpSendOptions) => Promise<void>>()
      .mockResolvedValue(undefined),
  };
  return {
    ...hardware,
    save: (token: string) =>
      saveAppliedClassicCards(
        hardware as unknown as Parameters<typeof saveAppliedClassicCards>[0],
        token,
        () => {},
        hardware.onProgress,
      ),
    apply: (
      filename: string,
      index = 0,
      targets = [first, second],
      persist = false,
      assertCurrent?: () => void,
      confirmEmbeddedFlash?: boolean,
      confirmation?: string,
    ) =>
      applyClassicReceivingCard(
        hardware as unknown as Parameters<typeof applyClassicReceivingCard>[0],
        bytes,
        filename,
        index,
        targets,
        persist,
        {
          assertCurrent,
          confirmEmbeddedFlash,
          compatibilityConfirmation: confirmation,
          onProgress: hardware.onProgress,
        },
      ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.decodeNcp.mockResolvedValue({ cabinets: [cabinet] });
  mocks.decodeRcfgx.mockReturnValue(rccb);
  mocks.getParameters.mockReturnValue([parameter]);
  mocks.readTopology.mockResolvedValue({
    revision: 'initial',
    current: { targets: [first, second], screens: [] },
  });
});

describe('Taurus receiving card configuration', () => {
  const layout = () =>
    ({
      owner: {},
      state: { current: { targets: [first], screens: [] }, revision: 'original' },
      check: vi.fn(),
      recheck: vi.fn(),
      scr: vi.fn(() => ({ screens: [] })),
    }) as unknown as TaurusLayout;

  const apply = (hardware: ReturnType<typeof fixture>, taurus: TaurusLayout) =>
    applyClassicReceivingCard(
      hardware as unknown as Parameters<typeof applyClassicReceivingCard>[0],
      bytes,
      'cabinet.rcfgx',
      0,
      [first],
      false,
      { taurus },
    );

  it('binds delayed flash saving to the login, across short TCP connections, exactly once', async () => {
    const session = layout();
    const writer = fixture();
    const { saveToken } = await apply(writer, session);
    expect(saveToken).toBeTruthy();
    expect(writer.applyReceivingCardConfig).toHaveBeenCalledOnce();
    expect(writer.persistReceivingCardConfig).not.toHaveBeenCalled();
    const saver = fixture();
    const save = (taurus: TaurusLayout) =>
      saveAppliedClassicCards(
        saver as unknown as Parameters<typeof saveAppliedClassicCards>[0],
        saveToken!,
        vi.fn(),
        undefined,
        taurus,
      );
    await expect(save(layout())).rejects.toThrow('устарели');
    const next = { ...layout(), owner: session.owner };
    await expect(save({ ...next, state: { ...next.state, revision: 'changed' } })).rejects.toThrow(
      'Топология изменилась',
    );
    expect(saver.persistReceivingCardConfig).not.toHaveBeenCalled();
    await save(next);
    await expect(save(next)).rejects.toThrow('устарели');
    expect(next.recheck).toHaveBeenCalledOnce();
    expect(saver.persistReceivingCardConfig).toHaveBeenCalledExactlyOnceWith(first);
    expect(saver.applyReceivingCardConfig).not.toHaveBeenCalled();
    expect(mocks.readTopology).not.toHaveBeenCalled();
  });

  it('stops after preflight if the layout changed before the write', async () => {
    const hardware = fixture();
    const taurus = layout();
    vi.mocked(taurus.recheck).mockRejectedValueOnce(new Error('changed externally'));
    await expect(apply(hardware, taurus)).rejects.toThrow('changed externally');
    expect(hardware.applyReceivingCardConfig).not.toHaveBeenCalled();
    expect(hardware.persistReceivingCardConfig).not.toHaveBeenCalled();
  });

  it('exports OSCFG with the player layout and discards a stale snapshot', async () => {
    const taurus = layout();
    const readReceivingCardConfig = vi.fn().mockResolvedValue({ ...rccb, binary: bytes });
    const hardware = { readReceivingCardConfig } as unknown as Parameters<
      typeof exportClassicCardBackup
    >[0];
    mocks.encodeOscfg.mockReturnValue(bytes);
    mocks.decodeOscfg.mockImplementation(() => mocks.encodeOscfg.mock.calls.at(-1)?.[0]);
    const backup = () => exportClassicCardBackup(hardware, 'original', vi.fn(), undefined, taurus);
    await expect(backup()).resolves.toEqual({ content: bytes.toString('base64') });
    expect(taurus.check).toHaveBeenCalledWith('original');
    expect(readReceivingCardConfig).toHaveBeenCalledExactlyOnceWith(first);
    expect(mocks.snapshot).not.toHaveBeenCalled();
    expect(mocks.encodeOscfg.mock.calls[0][0].screen).toBe(
      vi.mocked(taurus.scr).mock.results[0].value,
    );
    vi.mocked(taurus.recheck).mockRejectedValueOnce(new Error('changed externally'));
    await expect(backup()).rejects.toThrow('changed externally');
    expect(mocks.encodeOscfg).toHaveBeenCalledOnce();
  });
});

describe('classic receiving card configuration', () => {
  it('exports identical cards as a single profile, rechecks the layout and verifies the archive', async () => {
    const config = { ...rccb, binary: bytes };
    const readReceivingCardConfig = vi.fn().mockResolvedValue(config);
    const controller = { readReceivingCardConfig } as unknown as Parameters<
      typeof exportClassicCardBackup
    >[0];
    mocks.snapshot.mockResolvedValue({ config: { screens: [] }, targets: [first, second] });
    mocks.encodeOscfg.mockReturnValue(bytes);
    mocks.decodeOscfg.mockImplementation(() => mocks.encodeOscfg.mock.calls.at(-1)?.[0]);
    const progress = vi.fn();
    const run = () => exportClassicCardBackup(controller, 'rev', vi.fn(), progress);
    await expect(run()).resolves.toEqual({ content: bytes.toString('base64') });
    expect(mocks.snapshot).toHaveBeenCalledTimes(2);
    expect(readReceivingCardConfig.mock.calls).toEqual([[first], [second]]);
    expect(mocks.encodeOscfg).toHaveBeenCalledWith({
      screen: { screens: [] },
      readFailures: [],
      receivingCards: [{ filename: '0_0_0.rcfgx', targets: [first, second], config }],
    });
    expect(progress).toHaveBeenLastCalledWith({ phase: 'read', card: 2, total: 2, percent: 100 });
    mocks.decodeOscfg.mockReturnValueOnce({ receivingCards: [] });
    await expect(run()).rejects.toThrow('проверить параметры');
  });

  it('reports the omitted tables for each address before grouping identical profiles', async () => {
    const config = { ...rccb, binary: bytes };
    const readReceivingCardConfig = vi
      .fn()
      .mockResolvedValueOnce({
        ...config,
        echoedRegisters: [AddressMapping.LowGrayCodeTableAddr, AddressMapping.NewOETableAddr],
      })
      .mockResolvedValueOnce({ ...config, echoedRegisters: [AddressMapping.NewOETableAddr] });
    const controller = { readReceivingCardConfig } as unknown as Parameters<
      typeof exportClassicCardBackup
    >[0];
    mocks.snapshot.mockResolvedValue({ config: { screens: [] }, targets: [first, second] });
    mocks.encodeOscfg.mockReturnValue(bytes);
    mocks.decodeOscfg.mockImplementation(() => mocks.encodeOscfg.mock.calls.at(-1)?.[0]);
    await expect(exportClassicCardBackup(controller, 'rev', vi.fn())).resolves.toEqual({
      content: bytes.toString('base64'),
      omittedTables: [
        { target: first, tables: ['LowGrayCode', 'NewOE'] },
        { target: second, tables: ['NewOE'] },
      ],
    });
    expect(mocks.encodeOscfg.mock.calls[0][0].receivingCards).toHaveLength(1);
  });

  it('never exports partial card data, a changed topology or an empty map', async () => {
    const config = { ...rccb, binary: bytes };
    const readReceivingCardConfig = vi
      .fn()
      .mockResolvedValue(config)
      .mockResolvedValueOnce(config)
      .mockRejectedValueOnce(new Error('offline'));
    const controller = { readReceivingCardConfig } as unknown as Parameters<
      typeof exportClassicCardBackup
    >[0];
    const snapshot = { config: { screens: [] }, targets: [first, second] };
    mocks.snapshot
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce(snapshot)
      .mockRejectedValueOnce(new Error('stale'))
      .mockResolvedValueOnce({ ...snapshot, targets: [] });
    const run = () => exportClassicCardBackup(controller, 'rev', vi.fn());
    await expect(run()).rejects.toThrow(/2\/2\/3.*offline/);
    await expect(run()).rejects.toThrow('stale');
    await expect(run()).rejects.toThrow('нет приёмных карт');
    expect(mocks.encodeOscfg).not.toHaveBeenCalled();
  });

  it('restores only the mapped RCFGX profile from OSCFG after driver checks', async () => {
    const config = { ...rccb, binary: bytes };
    mocks.decodeOscfg.mockReturnValue({
      receivingCards: [
        { filename: 'one.rcfgx', targets: [first], config: rccb },
        { filename: 'two.rcfgx', targets: [second], config },
      ],
      readFailures: [],
    });
    const controller = fixture();
    const preview = await inspectClassicReceivingCard(bytes, 'backup.OSCFG');
    expect(preview.format).toBe('oscfg');
    expect(preview.cabinets[1]).toMatchObject({
      name: 'two.rcfgx',
      index: 1,
      targets: [second],
      model: 'ICN2053, 320 × 120 px',
    });
    await expect(controller.apply('backup.oscfg', 1, [first, second])).rejects.toThrow(
      'не назначен',
    );
    expect(controller.session.connection.send).not.toHaveBeenCalled();
    await expect(controller.apply('backup.oscfg', 1, [second])).rejects.toThrow(
      'совпадение драйвера',
    );
    controller.verifyReceivingCardConfig.mockResolvedValueOnce({
      ...matched,
      observedDriverChipType: ChipTypeEnum.Chip_MBI5153,
    });
    await expect(controller.apply('backup.oscfg', 1, [second])).rejects.toThrow(
      'совпадение драйвера',
    );
    expect(controller.applyReceivingCardConfig).not.toHaveBeenCalled();
    controller.verifyReceivingCardConfig.mockResolvedValue({
      ...matched,
      observedDriverChipType: ChipTypeEnum.Chip_ICN2053,
    });
    const result = await controller.apply('backup.oscfg', 1, [second]);
    expect(controller.applyReceivingCardConfig).toHaveBeenCalledExactlyOnceWith(second, config);
    expect(controller.persistReceivingCardConfig).not.toHaveBeenCalled();
    expect(result.saveToken).toBeTruthy();
  });

  it('rejects partial, empty and flash-writing OSCFG profiles before talking to the hardware', async () => {
    const receivingCards = [{ filename: 'card.rcfgx', config: rccb, targets: [first] }];
    mocks.decodeOscfg
      .mockReturnValueOnce({ receivingCards, readFailures: [second] })
      .mockReturnValueOnce({ receivingCards: [], readFailures: [] })
      .mockReturnValue({ receivingCards, readFailures: [] });
    const controller = fixture();
    await expect(controller.apply('backup.oscfg', 0, [first])).rejects.toThrow('Неполная');
    await expect(controller.apply('backup.oscfg', 0, [first])).rejects.toThrow('нет параметров');
    mocks.getParameters.mockReturnValue([
      { ...parameter, address: AddressMapping.ParameterStore2SpiFlashAddr },
    ]);
    await expect(controller.apply('backup.oscfg', 0, [first])).rejects.toThrow('флеш-памяти');
    expect(controller.session.connection.send).not.toHaveBeenCalled();
    expect(controller.applyReceivingCardConfig).not.toHaveBeenCalled();
  });

  it('inspects file type, cabinet model and writable records', async () => {
    await expect(inspectClassicReceivingCard(bytes, 'test.NCP')).resolves.toEqual({
      format: 'ncp',
      cabinets: [{ index: 0, name: 'Cabinet', model: 'Model', modelId: null, parameterCount: 1 }],
    });
    await expect(inspectClassicReceivingCard(bytes, 'test.RCFGX')).resolves.toEqual({
      format: 'rcfgx',
      cabinets: [
        { index: 0, name: 'test.RCFGX', model: 'ICN2053, 320 × 120 px', parameterCount: 1 },
      ],
    });
    await expect(inspectClassicReceivingCard(bytes, 'test.rcfg')).rejects.toThrow(/\.rcfgx/);
  });

  it('keeps the original index of writable cabinets in a mixed NCP package', async () => {
    const unsupported = {
      ...cabinet,
      parameters: [],
    };
    mocks.decodeNcp.mockResolvedValue({ cabinets: [unsupported, cabinet] });
    await expect(inspectClassicReceivingCard(bytes, 'test.ncp')).resolves.toEqual({
      format: 'ncp',
      cabinets: [{ index: 1, name: 'Cabinet', model: 'Model', modelId: null, parameterCount: 1 }],
    });
    const controller = fixture();
    await expect(controller.apply('test.ncp', 1, [first])).resolves.toMatchObject({
      message: expect.any(String),
    });
    expect(controller.sendClassicNcp).toHaveBeenCalledWith(cabinet, first, expect.any(Object));
  });

  it('accepts an RCFGX table write whose range overlaps a flash command address', async () => {
    const data = Buffer.alloc(91, 1);
    mocks.getParameters.mockReturnValueOnce([{ ...parameter, address: 0x0200_014f, data }]);
    await expect(inspectClassicReceivingCard(bytes, 'test.rcfgx')).resolves.toMatchObject({
      cabinets: [{ parameterCount: 1 }],
    });
  });

  it('recognizes explicit NCP flash commands but allows zero padding inside SDRAM settings', async () => {
    const sdramStart = 0x0200_014f;
    const vendorCabinet = {
      ...cabinet,
      parameters: [
        { ...parameter, address: sdramStart, data: Buffer.alloc(91) },
        {
          ...parameter,
          address: AddressMapping.ParameterStore2SpiFlashAddr,
          data: Buffer.from([0x0d]),
        },
        {
          ...parameter,
          address: AddressMapping.ParameterStore2SpiFlashAddr,
          data: Buffer.from([0]),
        },
        {
          ...parameter,
          address: AddressMapping.CoefficientInSpiFlashEraseAddr,
          data: Buffer.from([1]),
        },
      ],
    };
    mocks.decodeNcp.mockResolvedValue({ cabinets: [vendorCabinet] });
    await expect(inspectClassicReceivingCard(bytes, 'test.ncp')).resolves.toMatchObject({
      cabinets: [
        {
          flashOperations: [
            {
              record: 1,
              kind: 'store',
              address: AddressMapping.ParameterStore2SpiFlashAddr,
              value: '0d',
            },
            {
              record: 2,
              kind: 'store',
              address: AddressMapping.ParameterStore2SpiFlashAddr,
              value: '00',
            },
            {
              record: 3,
              kind: 'erase',
              address: AddressMapping.CoefficientInSpiFlashEraseAddr,
              value: '01',
            },
          ],
        },
      ],
    });
    const controller = fixture();
    await expect(controller.apply('test.ncp', 0, [first])).rejects.toThrow(/Подтвердите/);
    expect(mocks.readTopology).not.toHaveBeenCalled();
    expect(controller.sendClassicNcp).not.toHaveBeenCalled();
    await expect(
      controller.apply('test.ncp', 0, [first], false, undefined, true),
    ).resolves.toMatchObject({
      message: expect.any(String),
    });
    expect(controller.sendClassicNcp).toHaveBeenCalledWith(
      vendorCabinet,
      first,
      expect.any(Object),
    );
    expect(controller.persistReceivingCardConfig).not.toHaveBeenCalled();
  });

  it('rejects bytes that are not a NovaLCT archive', async () => {
    const screen = await vi.importActual<typeof screenSdk>('@novastar/screen');
    mocks.decodeNcp.mockImplementationOnce(screen.decodeNcpConfig);
    mocks.decodeRcfgx.mockImplementationOnce(screen.decodeReceivingCardConfig);
    await expect(inspectClassicReceivingCard(bytes, 'test.rcfgx')).rejects.toThrow();
    await expect(inspectClassicReceivingCard(bytes, 'test.ncp')).rejects.toThrow();
  });

  it('rejects invalid addresses, topologies and cabinet indices before writing', async () => {
    const controller = fixture();
    await expect(controller.apply('test.ncp', -1)).rejects.toThrow(/индекс/);
    await expect(controller.apply('test.ncp', 1)).rejects.toThrow(/не найдена/);
    await expect(controller.apply('test.ncp', 0, [{ ...first, port: 255 }])).rejects.toThrow(
      /адрес/,
    );
    await expect(controller.apply('test.ncp', 0, [{ ...first, receivingCard: 1 }])).rejects.toThrow(
      /топологии/,
    );
    expect(controller.sendClassicNcp).not.toHaveBeenCalled();
    expect(controller.applyReceivingCardConfig).not.toHaveBeenCalled();
  });

  it('checks every RCFGX target for NCP-only support before writing', async () => {
    const controller = fixture();
    const flags = Buffer.alloc(AddressMapping.ScannerFunctionTableOccupancy);
    flags[AddressMapping.NcpIsolateAddr - AddressMapping.ScannerFunctionTableAddr] = 16;
    controller.session.connection.send
      .mockResolvedValueOnce({ data: Buffer.alloc(flags.length) })
      .mockResolvedValueOnce({ data: flags });
    await expect(controller.apply('test.rcfgx')).rejects.toThrow(/2\/2\/3.*только.*NCP/);
    expect(controller.applyReceivingCardConfig).not.toHaveBeenCalled();
  });

  it('reads each distinct addressed model before the first NCP command, including embedded flash', async () => {
    const ncp = {
      ...cabinet,
      baseInfo: { cardModel: 'A10s Pro', moduleID: '4802' },
      firmware: { info: { modelId: 18434 } },
      parameters: [{ ...parameter, address: AddressMapping.ParameterStore2SpiFlashAddr }],
    };
    mocks.decodeNcp.mockResolvedValue({ cabinets: [ncp] });
    expect((await inspectClassicReceivingCard(bytes, 'test.ncp')).cabinets[0].modelId).toBe(18434);
    const controller = fixture();
    await controller.apply('test.ncp', 0, [first, first, second], false, undefined, true);
    const { send } = controller.session.connection;
    expect(
      send.mock.calls.map(([r]) => [r.tag, r.address, r.length, r.destination, r.port, r.rcvIndex]),
    ).toEqual([
      ['ReadScanCardModle', AddressMapping.ScanCardModleAddr, 2, 0, 0, 0],
      ['ReadScanCardModle', AddressMapping.ScanCardModleAddr, 2, 1, 1, 2],
    ]);
    expect(send.mock.invocationCallOrder[1]).toBeLessThan(
      controller.sendClassicNcp.mock.invocationCallOrder[0],
    );
    expect(controller.sendClassicNcp).toHaveBeenCalledTimes(2);
  });

  it('leaves even the first card untouched when the second NCP target is offline', async () => {
    const controller = fixture();
    controller.session.connection.send
      .mockResolvedValueOnce({ data: Buffer.from([2, 72]) })
      .mockRejectedValueOnce(new Error('timeout'));
    await expect(controller.apply('test.ncp')).rejects.toThrow(
      /2\/2\/3.*timeout.*Запись не начата/,
    );
    expect(controller.sendClassicNcp).not.toHaveBeenCalled();
  });

  it.each([[0], [0, 0], [255, 255], [2, 72, 0]])(
    'rejects invalid model bytes %s before NCP transfer',
    async (...values) => {
      const controller = fixture();
      controller.session.connection.send.mockResolvedValue({ data: Buffer.from(values) });
      await expect(controller.apply('test.ncp')).rejects.toThrow(/1\/1\/1.*модел/);
      expect(controller.sendClassicNcp).not.toHaveBeenCalled();
    },
  );

  it.each([{ baseInfo: { moduleID: '4802' } }, { firmware: { info: { modelId: 18434 } } }])(
    'stops all NCP writes on a model mismatch with %o',
    async metadata => {
      mocks.decodeNcp.mockResolvedValue({ cabinets: [{ ...cabinet, ...metadata }] });
      const controller = fixture();
      controller.session.connection.send
        .mockResolvedValueOnce({ data: Buffer.from([2, 72]) })
        .mockResolvedValueOnce({ data: Buffer.from([3, 72]) });
      await expect(controller.apply('test.ncp')).rejects.toThrow(
        /2\/2\/3.*A8SPro \(0x4803\).*A10SPro \(0x4802\)/,
      );
      expect(controller.sendClassicNcp).not.toHaveBeenCalled();
    },
  );

  it('rejects contradictory NCP models in preview and on direct apply', async () => {
    mocks.decodeNcp.mockResolvedValue({
      cabinets: [
        {
          ...cabinet,
          baseInfo: { moduleID: '4803' },
          firmware: { info: { modelId: 18434 } },
        },
      ],
    });
    const controller = fixture();
    await expect(inspectClassicReceivingCard(bytes, 'test.ncp')).rejects.toThrow(/разные модели/);
    await expect(controller.apply('test.ncp')).rejects.toThrow(/разные модели/);
    expect(controller.session.connection.send).not.toHaveBeenCalled();
    expect(controller.sendClassicNcp).not.toHaveBeenCalled();
  });

  it('stops between NCP probes if the connection changed', async () => {
    const controller = fixture();
    const { send } = controller.session.connection;
    await expect(
      controller.apply('test.ncp', 0, [first, second], false, () => {
        if (send.mock.calls.length) throw new Error('Подключение изменилось');
      }),
    ).rejects.toThrow(/Подключение изменилось/);
    expect(send).toHaveBeenCalledOnce();
    expect(controller.sendClassicNcp).not.toHaveBeenCalled();
  });

  it('stops after the connection changes during topology preflight', async () => {
    const controller = fixture();
    let current = true;
    const assertCurrent = () => {
      if (!current) throw new Error('Подключение изменилось');
    };
    mocks.readTopology.mockImplementationOnce(() => {
      current = false;
      return Promise.resolve({ current: { targets: [first, second] } });
    });
    await expect(controller.apply('test.ncp', 0, [first], false, assertCurrent)).rejects.toThrow(
      'Подключение изменилось',
    );
    expect(controller.sendClassicNcp).not.toHaveBeenCalled();
  });

  it('stops before verification and flash save after the connection changes during an active write', async () => {
    const controller = fixture();
    let current = true;
    const assertCurrent = () => {
      if (!current) throw new Error('Подключение изменилось');
    };
    controller.applyReceivingCardConfig.mockImplementationOnce(() => {
      current = false;
      return Promise.resolve();
    });
    await expect(
      controller.apply('test.rcfgx', 0, [first, second], true, assertCurrent),
    ).rejects.toThrow('Подключение изменилось');
    expect(controller.applyReceivingCardConfig.mock.calls).toEqual([[first, rccb]]);
    expect(controller.verifyReceivingCardConfig).toHaveBeenCalledTimes(2);
    expect(controller.verifyReceivingCardConfig.mock.invocationCallOrder[1]).toBeLessThan(
      controller.applyReceivingCardConfig.mock.invocationCallOrder[0],
    );
    expect(controller.persistReceivingCardConfig).not.toHaveBeenCalled();
  });

  it('writes and verifies each explicit card before any flash save', async () => {
    const controller = fixture();
    controller.verifyReceivingCardConfig
      .mockResolvedValueOnce(matched)
      .mockResolvedValueOnce(matched)
      .mockResolvedValueOnce({
        ...matched,
        status: 'incomplete',
        skipped: [{ reason: 'command' }],
      });
    await expect(
      controller.apply('test.rcfgx', 0, [first, first, second], true),
    ).resolves.toMatchObject({
      message: expect.stringMatching(/Совпали.*параметры.*сохранение/),
    });
    expect(controller.applyReceivingCardConfig.mock.calls).toEqual([
      [first, rccb],
      [second, rccb],
    ]);
    expect(controller.persistReceivingCardConfig.mock.calls).toEqual([[first], [second]]);
    expect(controller.verifyReceivingCardConfig.mock.invocationCallOrder[3]).toBeLessThan(
      controller.persistReceivingCardConfig.mock.invocationCallOrder[0],
    );
  });

  it('reports the failing address with partial progress and does not save on mismatch', async () => {
    const controller = fixture();
    controller.verifyReceivingCardConfig
      .mockResolvedValueOnce(matched)
      .mockResolvedValueOnce(matched)
      .mockResolvedValueOnce(matched)
      .mockResolvedValueOnce({
        status: 'mismatch',
        comparisons: [{ status: 'mismatch', field: 'GlobalBrightness' }],
        skipped: [],
      });
    await expect(controller.apply('test.rcfgx', 0, [first, second], true)).rejects.toThrow(
      /2\/2\/3.*GlobalBrightness.*Завершено карт: 1 из 2/,
    );
    expect(controller.persistReceivingCardConfig).not.toHaveBeenCalled();
  });

  it('does not save when a comparable RCFGX range could not be read', async () => {
    const controller = fixture();
    controller.verifyReceivingCardConfig.mockResolvedValueOnce(matched).mockResolvedValueOnce({
      ...matched,
      status: 'incomplete',
      skipped: [{ reason: 'read-failed' }],
    });
    await expect(controller.apply('test.rcfgx', 0, [first], true)).rejects.toThrow(
      /не удалось прочитать параметры для проверки/,
    );
    expect(controller.persistReceivingCardConfig).not.toHaveBeenCalled();
  });

  it('requires explicit consent for changed RCFGX dimensions and driver, bound to the exact operation', async () => {
    const controller = fixture();
    mocks.readTopology.mockResolvedValue({
      current: {
        targets: [first, second],
        screens: [{ cabinets: [{ ...first, width: 40, height: 40 }] }],
      },
    });
    controller.verifyReceivingCardConfig.mockResolvedValue({
      ...matched,
      observedDriverChipType: ChipTypeEnum.Chip_MBI5153,
    });
    const conflict = await controller
      .apply('test.rcfgx', 0, [first])
      .catch((error: unknown) => error);
    if (!(conflict instanceof RcfgxCompatibilityError)) throw new Error('Expected RCFGX conflict');
    expect(conflict.warnings).toEqual([
      expect.stringMatching(/1\/1\/1.*40×40.*320×120.*MBI5153.*ICN2053/),
    ]);
    await expect(
      controller.apply('test.rcfgx', 0, [first], true, undefined, false, conflict.confirmation),
    ).rejects.toThrow(RcfgxCompatibilityError);
    expect(controller.applyReceivingCardConfig).not.toHaveBeenCalled();
    await controller.apply(
      'test.rcfgx',
      0,
      [first],
      false,
      undefined,
      false,
      conflict.confirmation,
    );
    expect(controller.applyReceivingCardConfig).toHaveBeenCalledOnce();
    expect(controller.persistReceivingCardConfig).not.toHaveBeenCalled();
  });

  it('rechecks all applied cards before deferred flash storage and never retransmits the configuration', async () => {
    const controller = fixture();
    const { saveToken } = await controller.apply('test.rcfgx');
    expect(saveToken).toBeTruthy();
    expect(controller.persistReceivingCardConfig).not.toHaveBeenCalled();
    controller.verifyReceivingCardConfig.mockClear();
    await controller.save(saveToken!);
    expect(controller.verifyReceivingCardConfig.mock.invocationCallOrder[1]).toBeLessThan(
      controller.persistReceivingCardConfig.mock.invocationCallOrder[0],
    );
    expect(controller.applyReceivingCardConfig).toHaveBeenCalledTimes(2);
    await expect(controller.save(saveToken!)).rejects.toThrow(/устарели/);
    expect(controller.persistReceivingCardConfig).toHaveBeenCalledTimes(2);
  });

  it('refuses deferred saving after another write, changed layout or a mismatch on the last card', async () => {
    const controller = fixture();
    const old = await controller.apply('test.rcfgx');
    const { saveToken } = await controller.apply('test.rcfgx');
    await expect(controller.save(old.saveToken!)).rejects.toThrow(/устарели/);
    mocks.readTopology.mockResolvedValueOnce({ revision: 'changed' });
    await expect(controller.save(saveToken!)).rejects.toThrow(/Топология изменилась/);
    controller.verifyReceivingCardConfig
      .mockResolvedValueOnce(matched)
      .mockResolvedValueOnce({ ...matched, status: 'mismatch' });
    await expect(controller.save(saveToken!)).rejects.toThrow(/2\/2\/3.*Ничего не сохранено/);
    expect(controller.persistReceivingCardConfig).not.toHaveBeenCalled();
  });

  it('rejects encoded flash writes and NCP persistence requests before transfer', async () => {
    const controller = fixture();
    await expect(controller.apply('test.ncp', 0, [first], true)).rejects.toThrow(
      /доступно для RCFGX/,
    );
    mocks.getParameters.mockReturnValueOnce([
      { ...parameter, address: AddressMapping.ParameterStore2SpiFlashAddr },
    ]);
    await expect(controller.apply('test.rcfgx')).rejects.toThrow(/команду записи/);
    expect(controller.applyReceivingCardConfig).not.toHaveBeenCalled();
    expect(controller.sendClassicNcp).not.toHaveBeenCalled();
    expect(mocks.readTopology).not.toHaveBeenCalled();
  });

  it('reports the current card and total bytes across NCP transfers, finishing after readiness', async () => {
    const controller = fixture();
    controller.sendClassicNcp.mockImplementation((_cfg, _target, options) => {
      options.onProgress?.({
        completed: 1,
        total: 2,
        completedBytes: 25,
        totalBytes: 50,
        address: 0,
      });
      return Promise.resolve();
    });
    await controller.apply('test.ncp');
    expect(
      controller.onProgress.mock.calls.map(([p]) => [p.phase, p.card, p.total, p.percent]),
    ).toEqual([
      ['check', 1, 2, 0],
      ['check', 2, 2, 50],
      ['write', 1, 2, 0],
      ['write', 1, 2, 25],
      ['write', 1, 2, 50],
      ['write', 2, 2, 50],
      ['write', 2, 2, 75],
      ['write', 2, 2, 100],
    ]);
  });

  it('sends NCP per address and reports acknowledged bytes on failure', async () => {
    const controller = fixture();
    controller.sendClassicNcp
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce((_, __, options) => {
        options.onProgress?.({
          completed: 0,
          total: 1,
          completedBytes: 512,
          totalBytes: 1024,
          address: parameter.address,
        });
        return Promise.reject(new Error('timeout'));
      });
    await expect(controller.apply('test.ncp')).rejects.toThrow(
      /2\/2\/3.*timeout.*Завершено карт: 1 из 2.*512/,
    );
    expect(
      controller.sendClassicNcp.mock.calls.map(([cfg, target, options]) => [
        cfg,
        target,
        options.allReceivingCards,
      ]),
    ).toEqual([
      [cabinet, first, undefined],
      [cabinet, second, undefined],
    ]);
    expect(controller.persistReceivingCardConfig).not.toHaveBeenCalled();
  });
});
