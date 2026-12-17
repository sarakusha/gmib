import { readFileSync } from 'node:fs';

import { Request, TimeoutError } from '@novastar/codec';
import AddressMapping from '@novastar/native/AddressMapping';
import { NSCardTypeEnum } from '@novastar/native/NSCardType';
import { SubpixelLightPointLayoutEnum } from '@novastar/native/SubpixelLightPointLayout';
import { VirtualModeTypeEnum } from '@novastar/native/VirtualModeType';
import {
  decodeScreenConfig,
  encodeScreenConfig,
  isStandardScreen,
  type OscfgConfig,
  type ScrConfig,
} from '@novastar/screen';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applyClassicTopology,
  ClassicTopologyChangedError,
  exportClassicTopology,
  inspectClassicTopology,
  readClassicTopology,
  restoreClassicTopology,
} from '../src/classicTopology';

const store = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));

vi.mock('../src/localConfig', () => ({ default: store }));

const fixture = readFileSync(new URL('./fixtures/novastar-test.scr', import.meta.url));

function fixtureWithNewPort() {
  const config = decodeScreenConfig(fixture);
  const [screen] = config.screens;
  if (!isStandardScreen(screen)) throw new Error('Test fixture must have a standard screen');
  for (const card of screen.ScannerRegionList) {
    if (card.PortIndex === 2) card.PortIndex = 3;
  }
  return encodeScreenConfig(config);
}

function setup(
  current = decodeScreenConfig(fixture),
  mac = '00:12:34:56:78:9a',
  model = 20,
  portCount?: number,
) {
  const device = {
    devices: [{ model, mac, portCount }],
    modulations: [],
    get screens() {
      return current.screens;
    },
    readTopology: vi.fn(async () => current),
    readStoredTopology: vi.fn(async () => undefined),
    readTopologyVirtualMap: vi.fn<() => Promise<number | undefined>>(async () => 0),
    preflightOscfgRestore: vi.fn(async (_config: OscfgConfig) => undefined),
    restoreOscfg: vi.fn(async ({ screen }: OscfgConfig) => {
      if (!screen) throw new Error('Missing topology');
      current = screen;
    }),
  };
  return { controller: device as unknown as Parameters<typeof readClassicTopology>[0], device };
}

async function currentRevision(controller: Parameters<typeof readClassicTopology>[0]) {
  const { revision } = await readClassicTopology(controller);
  if (!revision) throw new Error('Expected writable topology');
  return revision;
}

beforeEach(() => {
  let backups: Record<string, string> = {};
  store.get.mockReset().mockImplementation(() => backups);
  store.set.mockReset().mockImplementation((_key, value: Record<string, string>) => {
    backups = value;
  });
});

describe('classic SCR topology', () => {
  const timeout = (
    tag = 'ReadTopologyVirtualMode',
    register = AddressMapping.VirtualMapAddrNew,
  ) => {
    const req = new Request(1, tag);
    req.address = register;
    return new TimeoutError(req, tag);
  };

  function twoPortFixture() {
    const original = decodeScreenConfig(fixture);
    const [screen] = original.screens;
    if (!isStandardScreen(screen)) throw new Error('Test fixture must have a standard screen');
    for (const card of screen.ScannerRegionList) {
      if (card.PortIndex === 2) {
        card.PortIndex = 1;
        card.ConnectIndex += 5;
      }
    }
    return original;
  }

  it('lets MCTRL300 use the saved ordinary RGB layout when its second register times out and reread confirms map 0', async () => {
    const original = twoPortFixture();
    const { controller, device } = setup(original, '00:12:34:56:78:9a', NSCardTypeEnum.Sender);
    device.readTopology.mockRejectedValue(timeout());
    const scr = encodeScreenConfig(original);
    device.readTopology.mockRejectedValue(timeout(undefined, AddressMapping.VirtualModeAddrNew));
    const state = await readClassicTopology(controller);
    expect(state.canWriteTopology).not.toBe(false);
    expect(state.warning).toBeUndefined();
    expect(device.readTopologyVirtualMap).toHaveBeenCalledWith(0);

    const inspection = await inspectClassicTopology(controller, scr, 'screen.scr');
    expect(inspection.canApply).not.toBe(false);
    expect(inspection.warnings).toEqual([]);
    expect(inspection.sourceRevision).toEqual(state.revision);
    await expect(
      applyClassicTopology(controller, scr, 'screen.scr', inspection.sourceRevision!),
    ).resolves.toMatchObject({
      backupAvailable: true,
      warning: undefined,
    });
    const backups = store.set.mock.calls[0][1] as Record<string, string>;
    expect(JSON.parse(Object.values(backups)[0])).toMatchObject({ storedOnly: true });

    await expect(
      restoreClassicTopology(controller, await currentRevision(controller)),
    ).resolves.toMatchObject({
      backupAvailable: false,
      warning: undefined,
    });
    expect(device.restoreOscfg).toHaveBeenCalledTimes(2);
  });

  it('keeps the preview when a valid SCR cannot run on the connected controller', async () => {
    const { controller, device } = setup(
      twoPortFixture(),
      '00:12:34:56:78:9a',
      NSCardTypeEnum.Sender,
      2,
    );
    device.readTopology.mockRejectedValue(timeout());
    const message = 'В SCR указан порт 3 контроллера 1. Доступно портов: 2.';
    await expect(inspectClassicTopology(controller, fixture, 'screen.scr')).resolves.toMatchObject({
      target: { screens: [{ ports: [0, 1, 2] }] },
      warnings: [message],
      canApply: false,
    });
    await expect(
      applyClassicTopology(controller, fixture, 'screen.scr', await currentRevision(controller)),
    ).rejects.toThrow(message);
    expect(device.preflightOscfgRestore).not.toHaveBeenCalled();
    expect(device.restoreOscfg).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
  });

  it('keeps the preview but rejects a virtual-mode SCR in the ordinary RGB fallback', async () => {
    const original = twoPortFixture();
    const { controller, device } = setup(original, '00:12:34:56:78:9a', NSCardTypeEnum.Sender);
    device.readTopology.mockRejectedValue(timeout());
    const virtual = twoPortFixture();
    virtual.screens[0].VirtualMode = VirtualModeTypeEnum.Led3;
    const scr = encodeScreenConfig(virtual);
    await expect(inspectClassicTopology(controller, scr, 'screen.scr')).resolves.toMatchObject({
      target: { screens: [{ ports: [0, 1] }] },
      canApply: false,
      warnings: [expect.stringContaining('Расширенный виртуальный режим недоступен')],
    });
    await expect(
      applyClassicTopology(controller, scr, 'screen.scr', await currentRevision(controller)),
    ).rejects.toThrow('только обычные RGB-схемы');
    expect(device.restoreOscfg).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
  });

  it.each([129, 255, undefined])(
    'keeps MCTRL300 read-only when reread of the extended map returns %s',
    async map => {
      const { controller, device } = setup(
        twoPortFixture(),
        '00:12:34:56:78:9a',
        NSCardTypeEnum.Sender,
      );
      device.readTopology.mockRejectedValue(timeout(undefined, AddressMapping.VirtualModeAddrNew));
      device.readTopologyVirtualMap.mockResolvedValue(map);
      await expect(readClassicTopology(controller)).resolves.toMatchObject({
        canWriteTopology: false,
      });
      expect(device.restoreOscfg).not.toHaveBeenCalled();
    },
  );

  it('shows stored geometry when the virtual-mode request times out', async () => {
    const { controller, device } = setup();
    device.readTopology.mockRejectedValueOnce(timeout());
    await expect(readClassicTopology(controller)).resolves.toMatchObject({
      current: { screens: [{ width: 200, height: 120, cards: 15 }] },
      warning: expect.stringContaining('виртуального режима'),
      canWriteTopology: false,
      backupAvailable: false,
    });
    expect(device.readStoredTopology).toHaveBeenCalledOnce();
    expect(device.restoreOscfg).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
  });

  it('decodes an SCR and exposes its targets in read-only mode without hardware preflight', async () => {
    const { controller, device } = setup();
    device.readTopology.mockRejectedValueOnce(timeout());
    await expect(
      inspectClassicTopology(controller, fixtureWithNewPort(), 'screen.scr'),
    ).resolves.toMatchObject({
      target: { screens: [{ ports: [0, 1, 3] }] },
      canApply: false,
      warnings: expect.arrayContaining([expect.stringContaining('ещё не выполнена')]),
    });
    expect(device.preflightOscfgRestore).not.toHaveBeenCalled();
    expect(device.restoreOscfg).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
  });

  it('rejects apply and restore while full read is unavailable, then retries a full read', async () => {
    const { controller, device } = setup();
    const revision = await currentRevision(controller);
    device.readTopology.mockRejectedValueOnce(timeout()).mockRejectedValueOnce(timeout());

    await expect(applyClassicTopology(controller, fixture, 'screen.scr', revision)).rejects.toThrow(
      'Для записи требуется полное чтение',
    );
    await expect(restoreClassicTopology(controller, revision)).rejects.toThrow(
      'Для записи требуется полное чтение',
    );
    expect(device.restoreOscfg).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();

    await expect(
      applyClassicTopology(controller, fixture, 'screen.scr', await currentRevision(controller)),
    ).resolves.toMatchObject({
      backupAvailable: true,
    });
    expect(device.restoreOscfg).toHaveBeenCalledOnce();
  });

  it('propagates another request timeout instead of presenting it as valid saved geometry', async () => {
    const { controller, device } = setup();
    const error = timeout('ReadSender_SoftwareSpace');
    device.readTopology.mockRejectedValueOnce(error);
    await expect(readClassicTopology(controller)).rejects.toBe(error);
    expect(device.readStoredTopology).not.toHaveBeenCalled();
  });

  it('lists the actual sender, port and card addresses during a read-only inspection', async () => {
    const { controller, device } = setup();
    const result = await inspectClassicTopology(controller, fixtureWithNewPort(), 'screen.SCR');

    expect(result.target.screens).toMatchObject([
      { width: 200, height: 120, cards: 15, ports: [0, 1, 3] },
    ]);
    expect(result.target.targets.at(-1)).toEqual({ sender: 0, port: 3, receivingCard: 4 });
    expect(result.warnings).toContainEqual(expect.stringContaining('Меняются адреса'));
    expect(device.preflightOscfgRestore).toHaveBeenCalledTimes(2);
    expect(device.restoreOscfg).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
  });

  it('shows an offset-only change without changing dimensions or target addresses', async () => {
    const { controller } = setup();
    const target = decodeScreenConfig(fixture);
    const [screen] = target.screens;
    if (!isStandardScreen(screen)) throw new Error('Test fixture must have a standard screen');
    const original = await readClassicTopology(controller);
    screen.X = (screen.X ?? 0) + 32;
    screen.Y = (screen.Y ?? 0) + 16;

    const preview = await inspectClassicTopology(
      controller,
      encodeScreenConfig(target),
      'screen.scr',
    );
    expect(preview.target.screens).toEqual([
      { ...original.current.screens[0], offset: { x: screen.X, y: screen.Y } },
    ]);
    expect(preview.target.targets).toEqual(original.current.targets);
    expect(preview.warnings).toContain('Сохранённая топология экрана будет заменена.');
  });

  it('enumerates a simple grid with nonzero sender, port and screen origin', async () => {
    const original = decodeScreenConfig(fixture);
    const screens = [
      {
        Type: 0,
        X: 40,
        Y: 80,
        SenderIndex: 2,
        ScanBdCols: 2,
        ScanBdRows: 2,
        PortCols: 1,
        PortRows: 1,
        PixelColsInScanBd: 32,
        PixelRowsInScanBd: 16,
        PortScanBdInfoList: [
          {
            PortIndex: 3,
            ConnectType: 0,
            ScanBdBegColNo: 0,
            ScanBdBegRowNo: 0,
            ScanBdEndColNo: 2,
            ScanBdEndRowNo: 2,
          },
        ],
      },
    ] as ScrConfig['screens'];
    const { controller } = setup({ ...original, screens });
    const result = await readClassicTopology(controller);
    expect(result.current.screens).toMatchObject([
      { width: 64, height: 32, cards: 4, ports: [3], offset: { x: 40, y: 80 } },
    ]);
    expect(result.current.screens[0].cabinets).toMatchObject([
      { receivingCard: 0, x: 40, y: 80 },
      { receivingCard: 1, x: 72, y: 80 },
      { receivingCard: 2, x: 72, y: 96 },
      { receivingCard: 3, x: 40, y: 96 },
    ]);
    expect(result.current.targets).toEqual(
      [0, 1, 2, 3].map(receivingCard => ({
        sender: 2,
        port: 3,
        receivingCard,
      })),
    );
  });

  it('rejects a stale preview after another operator applies a different SCR on the same connection', async () => {
    const { controller, device } = setup();
    const preview = await inspectClassicTopology(controller, fixture, 'first.scr');
    const other = fixtureWithNewPort();
    const second = await inspectClassicTopology(controller, other, 'second.scr');
    expect(preview.sourceRevision).toEqual(second.sourceRevision);
    const result = await applyClassicTopology(
      controller,
      other,
      'second.scr',
      second.sourceRevision!,
    );
    expect(result.revision).toBe(await currentRevision(controller));
    await expect(
      applyClassicTopology(controller, fixture, 'first.scr', preview.sourceRevision!),
    ).rejects.toThrow(ClassicTopologyChangedError);
    expect(device.restoreOscfg).toHaveBeenCalledOnce();
    expect(store.set).toHaveBeenCalledOnce();
    const refreshed = await inspectClassicTopology(controller, fixture, 'first.scr');
    expect(refreshed.warnings).toContainEqual(expect.stringContaining('Меняются адреса'));
    await applyClassicTopology(controller, fixture, 'first.scr', refreshed.sourceRevision!);
    expect(device.restoreOscfg).toHaveBeenCalledTimes(2);
  });

  it('detects moved cabinets even with an identical summary and leaves the backup untouched', async () => {
    const config = decodeScreenConfig(fixture);
    const { controller, device } = setup(config);
    const state = await readClassicTopology(controller);
    const [screen] = config.screens;
    if (!isStandardScreen(screen)) throw new Error('Expected standard screen');
    const [a, b] = screen.ScannerRegionList;
    [a.Y, b.Y] = [b.Y, a.Y];
    const updated = (await readClassicTopology(controller)).current;
    expect(updated.targets).toEqual(state.current.targets);
    expect(updated.screens[0].cabinets).not.toEqual(state.current.screens[0].cabinets);
    await expect(
      applyClassicTopology(controller, fixture, 'file.scr', state.revision!),
    ).rejects.toThrow(ClassicTopologyChangedError);
    expect(device.preflightOscfgRestore).not.toHaveBeenCalled();
    expect(device.restoreOscfg).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
  });

  it('ignores regenerated metadata and region order but notices changed virtual parameters', async () => {
    const config = decodeScreenConfig(fixture);
    const { controller } = setup(config);
    const revision = await currentRevision(controller);
    const [screen] = config.screens;
    if (!isStandardScreen(screen)) throw new Error('Expected standard screen');
    screen.UUID = '5920e144-b979-41d9-b2cf-f3d2c4dcf400';
    screen.ScannerRegionList.reverse();
    expect(await currentRevision(controller)).toBe(revision);
    screen.VirtualModeParams = {
      SubpixelModeNew: 0,
      SubpixelLightPointLayout: SubpixelLightPointLayoutEnum.RGB,
      IsVirtualScreen: true,
    };
    expect(await currentRevision(controller)).not.toBe(revision);
  });

  it('will not restore a replacement backup even if the current layout is unchanged', async () => {
    const { controller, device } = setup();
    const original = await currentRevision(controller);
    const saved = await applyClassicTopology(controller, fixture, 'same.scr', original);
    expect(saved.revision).not.toBe(original);
    const backups = store.get();
    const [key] = Object.keys(backups);
    backups[key] = JSON.stringify({
      ...JSON.parse(backups[key]),
      scr: fixtureWithNewPort().toString('base64'),
    });
    await expect(restoreClassicTopology(controller, saved.revision!)).rejects.toThrow(
      ClassicTopologyChangedError,
    );
    expect(device.restoreOscfg).toHaveBeenCalledOnce();
    expect(store.set).toHaveBeenCalledOnce();
    expect((await readClassicTopology(controller)).backupAvailable).toBe(true);
  });

  it('exports the current SCR without changing the saved rollback or writing to the device', async () => {
    const { controller, device } = setup();
    const before = await currentRevision(controller);
    const state = await applyClassicTopology(
      controller,
      fixtureWithNewPort(),
      'changed.scr',
      before,
    );
    expect(state.backup?.layout.screens[0].ports).toEqual([0, 1, 2]);
    expect(state.backup?.createdAt).toEqual(expect.any(Number));
    const file = await exportClassicTopology(controller, state.revision!);
    const preview = await inspectClassicTopology(
      controller,
      Buffer.from(file.content, 'base64'),
      'export.scr',
    );
    expect(preview.target).toEqual(state.current);
    await expect(exportClassicTopology(controller, before)).rejects.toThrow(
      ClassicTopologyChangedError,
    );
    expect(store.set).toHaveBeenCalledOnce();
    expect(device.restoreOscfg).toHaveBeenCalledOnce();
    const backups = store.get();
    const [key] = Object.keys(backups);
    const legacy = JSON.parse(backups[key]);
    delete legacy.createdAt;
    backups[key] = JSON.stringify(legacy);
    const old = await readClassicTopology(controller);
    expect(old.backup?.createdAt).toBeUndefined();
    expect(old.backup?.layout).toEqual(state.backup?.layout);
    await expect(restoreClassicTopology(controller, old.revision!)).resolves.toMatchObject({
      backupAvailable: false,
    });
  });

  it('saves the original before writing, keeps it on another apply, and restores it', async () => {
    const { controller, device } = setup();
    const bytes = fixtureWithNewPort();
    await expect(
      applyClassicTopology(controller, bytes, 'screen.scr', await currentRevision(controller)),
    ).resolves.toMatchObject({
      current: { screens: [{ ports: [0, 1, 3] }] },
      backupAvailable: true,
    });
    expect(store.set.mock.invocationCallOrder[0]).toBeLessThan(
      device.restoreOscfg.mock.invocationCallOrder[0],
    );
    await applyClassicTopology(controller, bytes, 'screen.scr', await currentRevision(controller));
    expect(store.set).toHaveBeenCalledTimes(1);

    await expect(
      restoreClassicTopology(controller, await currentRevision(controller)),
    ).resolves.toMatchObject({
      current: { screens: [{ ports: [0, 1, 2] }] },
      backupAvailable: false,
    });
    expect(store.set).toHaveBeenLastCalledWith('classicTopologyBackups', {});
  });

  it('keeps the backup if saved readback differs after the write', async () => {
    const { controller, device } = setup();
    device.restoreOscfg.mockResolvedValue(undefined);
    await expect(
      applyClassicTopology(
        controller,
        fixtureWithNewPort(),
        'screen.scr',
        await currentRevision(controller),
      ),
    ).rejects.toThrow('Сохранённая топология отличается');
    await expect(readClassicTopology(controller)).resolves.toMatchObject({ backupAvailable: true });
    const replacement = setup(decodeScreenConfig(fixture), '00:12:34:56:78:9b');
    await expect(
      restoreClassicTopology(replacement.controller, await currentRevision(replacement.controller)),
    ).rejects.toThrow('отсутствует');
    expect(replacement.device.restoreOscfg).not.toHaveBeenCalled();
  });

  it('detects changed cabinet positions even when dimensions and addresses match', async () => {
    const { controller, device } = setup();
    const wrong = decodeScreenConfig(fixture);
    const [screen] = wrong.screens;
    if (!isStandardScreen(screen)) throw new Error('Test fixture must have a standard screen');
    const [first, second] = screen.ScannerRegionList;
    [first.X, second.X] = [second.X, first.X];
    [first.Y, second.Y] = [second.Y, first.Y];
    const revision = await currentRevision(controller);
    device.readTopology
      .mockResolvedValueOnce(decodeScreenConfig(fixture))
      .mockResolvedValueOnce(wrong);

    await expect(applyClassicTopology(controller, fixture, 'screen.scr', revision)).rejects.toThrow(
      'Сохранённая топология отличается',
    );
  });

  it('accepts NSSD readback with regenerated metadata and normalized region order', async () => {
    const { controller, device } = setup();
    const stored = decodeScreenConfig(fixture);
    const [screen] = stored.screens;
    if (!isStandardScreen(screen)) throw new Error('Test fixture must have a standard screen');
    stored.version = 1006;
    stored.dviVersion = 1001;
    screen.UUID = '5920e144-b979-41d9-b2cf-f3d2c4dcf400';
    screen.ScannerRegionList = [...screen.ScannerRegionList].reverse();
    const revision = await currentRevision(controller);
    device.readTopology
      .mockResolvedValueOnce(decodeScreenConfig(fixture))
      .mockResolvedValueOnce(stored);

    await expect(
      applyClassicTopology(controller, fixture, 'screen.scr', revision),
    ).resolves.toMatchObject({
      backupAvailable: true,
    });
  });

  it('rejects a stale session after preflight before saving or sending anything', async () => {
    const { controller, device } = setup();
    const assertCurrent = () => {
      throw new Error('Stale connection');
    };
    await expect(
      applyClassicTopology(
        controller,
        fixture,
        'screen.scr',
        await currentRevision(controller),
        assertCurrent,
      ),
    ).rejects.toThrow('Stale connection');
    expect(store.set).not.toHaveBeenCalled();
    expect(device.restoreOscfg).not.toHaveBeenCalled();
  });

  it('keeps the original backup if the session changed before restore readback', async () => {
    const { controller } = setup();
    await applyClassicTopology(
      controller,
      fixtureWithNewPort(),
      'screen.scr',
      await currentRevision(controller),
    );
    const assertCurrent = vi
      .fn()
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new Error('Stale connection');
      });
    await expect(
      restoreClassicTopology(controller, await currentRevision(controller), assertCurrent),
    ).rejects.toThrow('Stale connection');
    expect(store.set).toHaveBeenCalledTimes(1);
    await expect(readClassicTopology(controller)).resolves.toMatchObject({ backupAvailable: true });
  });

  it('blocks the write before saving a backup if rollback preflight fails', async () => {
    const { controller, device } = setup();
    device.preflightOscfgRestore
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Invalid original'));
    await expect(
      applyClassicTopology(controller, fixture, 'screen.scr', await currentRevision(controller)),
    ).rejects.toThrow('Invalid original');
    expect(device.restoreOscfg).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
  });
});
