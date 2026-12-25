import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { Duplex } from 'node:stream';

import express from 'express';
import { Connection, ErrorType, Packet, RESPONSE } from '@novastar/codec';
import { LEDDisplyTypeEnum } from '@novastar/native/LEDDisplyType';
import {
  type BitErrorProbe,
  decodeScreenConfig,
  type LEDDisplayInfo,
  ScreenConfigurator,
  type SessionAPI,
} from '@novastar/screen';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ClassicEthernetReport } from '/@common/classicEthernet';
import type { ClassicTopologyInspection, ClassicTopologyState } from '/@common/classicTopology';
import type { ClassicCardTarget } from '/@common/classicReceivingCard';

import master from '../src/MasterBrowser';
import localConfig from '../src/localConfig';
import NovastarLoader from '../src/NovastarLoader';
import api from '../src/novastarApi';
import { withTaurusController } from '../src/taurusController';

vi.mock('../src/screen', () => ({}));
const warn = vi.hoisted(() => vi.fn());
vi.mock('electron-log', () => ({ default: { warn } }));
vi.mock('../src/localConfig', () => ({ default: { get: vi.fn(), set: vi.fn() } }));
vi.mock('../src/licenseState', () => ({
  hasLicenseCapability: () => true,
  requireLicenseCapability: vi.fn(),
}));
vi.mock('../src/taurusController', () => ({ withTaurusController: vi.fn() }));

const device = '192.0.2.1:5200';
const devices: Map<string, unknown> = master['novastarControls'];
const controller = {
  screens: [] as object[],
  WriteDisplayMode: vi.fn(),
  WriteGamma: vi.fn(),
  WriteRGBVBrightness: vi.fn(),
  GetScreenAllPort: vi.fn(),
  ReadFirstDisplayMode: vi.fn(),
  ReadFirstGamma: vi.fn(),
  ReadFirstRGBVBrightness: vi.fn(),
  WriteBrightness: vi.fn(),
  setMapping: vi.fn(),
  mappingEnabled: null as boolean | null,
  configurationId: 'connection-1',
  configurationBusy: false,
  telemetryBusy: false,
  get isBusy() {
    return this.configurationBusy || this.telemetryBusy;
  },
  devices: [] as object[],
  readTopology: vi.fn(),
  preflightOscfgRestore: vi.fn(),
  restoreOscfg: vi.fn(),
  diagnoseReceivingCard: vi.fn(),
  startBitErrorMeasurement: vi.fn(),
  inspectReceivingCardCalibration: vi.fn(),
  restoreReceivingCardCalibration: vi.fn(),
  persistReceivingCardCalibration: vi.fn(),
  session: { connection: { isConnected: true, once: vi.fn() } },
};

const inspectCard = (target: ClassicCardTarget, checksum = 1) => ({
  target,
  source: { source: 'receiving-card-flash', raw: 0 },
  flash: {
    status: 'ready',
    verification: 'coefficients',
    rows: 1,
    columns: 1,
    modules: [{ row: 0, column: 0, status: 'present', expectedFlash: true, checksum }],
  },
});

function enableCalibration() {
  controller.inspectReceivingCardCalibration.mockImplementation((target: ClassicCardTarget) =>
    inspectCard(target),
  );
  controller.restoreReceivingCardCalibration.mockImplementation((target: ClassicCardTarget) => ({
    ...inspectCard(target),
    persisted: false,
  }));
  controller.persistReceivingCardCalibration.mockResolvedValue(undefined);
}

async function nextToken(response: Response) {
  expect(response.status).toBe(200);
  const { token } = (await response.json()) as { token: string };
  expect(token).toBeTruthy();
  return token;
}

describe('NovaStar screen writes over HTTP', () => {
  const app = express().use(express.json()).use(api);
  let server: ReturnType<typeof app.listen>;
  let url: string;

  beforeAll(async () => {
    // Replace just the hardware-backed controller, keeping the real router and MasterBrowser.
    devices.set(device, controller);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/screens`;
  });

  afterAll(async () => {
    master.telemetry.cache.delete(device);
    master['removeController'](device);
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve())),
    );
  });

  beforeEach(() => {
    controller.screens = [];
    controller.devices = [];
    controller.mappingEnabled = null;
    controller.configurationId = 'connection-1';
    controller.session.connection.isConnected = true;
    vi.resetAllMocks();
    controller.GetScreenAllPort.mockReturnValue([{ SenderIndex: 0, PortIndex: 0 }]);
    controller.WriteDisplayMode.mockResolvedValue(true);
    controller.WriteGamma.mockResolvedValue(true);
    controller.WriteRGBVBrightness.mockResolvedValue(true);
  });

  const put = (operation: string, value: unknown, screen?: unknown) =>
    fetch(`${url}/${operation}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: device, value, screen }),
    });

  const mapping = (body: object) =>
    fetch(new URL('/mapping', url), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  const telemetry = () =>
    fetch(new URL('/telemetry/start', url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: device, selectors: [0] }),
    });

  const configuration = (operation: string, fields: object = {}) =>
    fetch(new URL(`/configuration/${operation}`, url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: device, connectionId: 'connection-1', ...fields }),
    });

  describe('brightness targets', () => {
    const controls: Map<string, unknown> = master['taurusControls'];
    const path = 'taurus:AX1234';
    const info = { sn: 'AX1234', address: '192.0.2.2' };
    const client = { setBrightness: vi.fn() };
    const change = vi.fn();
    const brightness = (target: string, fields: object = {}) =>
      fetch(`${url}/brightness`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: target, value: 41, ...fields }),
      });

    beforeEach(() => {
      master.on('change', change);
    });
    afterEach(() => {
      master.off('change', change);
      controls.delete(path);
      controls.delete('taurus:BX1234');
    });

    it.each(['192.0.2.99', path, 'taurus:*'])('returns 404 for absent target %s', async target => {
      expect((await brightness(target)).status).toBe(404);
      expect(change).not.toHaveBeenCalled();
    });

    it.each([path, 'taurus:1234', info.address, 'taurus:*'])(
      'rejects %s while the Taurus session is unavailable',
      async target => {
        vi.mocked(localConfig.get).mockReturnValue({ AX1234: 'saved' });
        const player = { info, brightness: 80 };
        controls.set(path, player);
        const response = await brightness(target, { screen: -1 });
        expect(response.status).toBe(409);
        expect(await response.text()).toBe(
          target === 'taurus:*' ? 'Нет подключённых Taurus' : 'Нет соединения с Taurus',
        );
        expect(player.brightness).toBe(80);
        expect(change).not.toHaveBeenCalled();
      },
    );

    it('reports pending and rejected logins without using the pending client', async () => {
      controls.set(path, { info, pendingClient: client });
      const pending = await brightness(path);
      expect(pending.status).toBe(409);
      expect(await pending.text()).toBe('Идёт подключение к Taurus');
      controls.set(path, { info, loginFailed: true });
      const rejected = await brightness(path);
      expect(rejected.status).toBe(409);
      expect(await rejected.text()).toBe('Требуется вход в Taurus');
      expect(client.setBrightness).not.toHaveBeenCalled();
    });

    it('rejects a screen index for Taurus, including a legacy IP binding', async () => {
      controls.set(path, { info, client });
      for (const target of [path, info.address, 'taurus:*']) {
        expect((await brightness(target, { screen: 0 })).status).toBe(400);
      }
      expect(client.setBrightness).not.toHaveBeenCalled();
    });

    it('resolves a unique suffix and forwards the persistence flag', async () => {
      const player = { info, client, brightness: 80 };
      controls.set(path, player);
      expect((await brightness('taurus:1234', { persist: true })).status).toBe(200);
      expect(client.setBrightness).toHaveBeenCalledExactlyOnceWith(41, true);
      expect(player.brightness).toBe(41);
      expect(change).toHaveBeenCalledExactlyOnceWith(path, {
        taurus: expect.objectContaining({ brightness: 41 }),
      });
    });

    it('checks ambiguity before filtering disconnected players for broadcast', async () => {
      controls.set(path, { info, client });
      controls.set('taurus:BX1234', { info: { sn: 'BX1234' } });
      expect((await brightness('taurus:1234')).status).toBe(409);
      expect(client.setBrightness).not.toHaveBeenCalled();
      expect((await brightness('taurus:*')).status).toBe(200);
      expect(client.setBrightness).toHaveBeenCalledExactlyOnceWith(41, false);
      expect(change).toHaveBeenCalledTimes(1);
    });

    it('keeps Taurus firmware and brightness writes mutually exclusive across aliases', async () => {
      const gate = Promise.withResolvers<void>();
      const player = { info, client, configurationBusy: true };
      controls.set(path, player);
      expect((await brightness('taurus:*')).status).toBe(409);
      expect(client.setBrightness).not.toHaveBeenCalled();
      player.configurationBusy = false;
      client.setBrightness.mockReturnValueOnce(gate.promise);
      const pending = brightness(info.address);
      await vi.waitFor(() => expect(client.setBrightness).toHaveBeenCalledOnce());
      try {
        await expect(master.applyTaurusFirmware(path, 'test.ncp', 0, [])).rejects.toThrow(
          'Taurus занят',
        );
      } finally {
        gate.resolve();
      }
      expect((await pending).status).toBe(200);
      expect(player).not.toHaveProperty('brightnessWrite');
    });

    it('reports a transport failure even if another broadcast target succeeds', async () => {
      const failed = { setBrightness: vi.fn().mockRejectedValue(new Error('transport failed')) };
      controls.set(path, { info, client });
      controls.set('taurus:BX1234', { info: { sn: 'BX1234' }, client: failed });
      expect((await brightness('taurus:*')).status).toBe(500);
      expect(client.setBrightness).toHaveBeenCalledExactlyOnceWith(41, false);
      expect(failed.setBrightness).toHaveBeenCalledExactlyOnceWith(41, false);
      expect(change).toHaveBeenCalledTimes(1);
    });

    it.each(['client', 'control'])('ignores a reply from a replaced %s', async replaced => {
      const player = { info, client, brightness: 80 };
      controls.set(path, player);
      client.setBrightness.mockImplementationOnce(async () => {
        if (replaced === 'client') player.client = { setBrightness: vi.fn() };
        else controls.set(path, { ...player });
      });
      expect((await brightness(path)).status).toBe(409);
      expect(player.brightness).toBe(80);
      expect(change).not.toHaveBeenCalled();
    });
  });

  describe('Taurus Ethernet diagnostics', () => {
    const path = 'taurus:ABCD1234';
    const address = '192.0.2.2';
    const first = { sender: 0, port: 0, receivingCard: 1 };
    const second = { sender: 0, port: 1, receivingCard: 0 };
    const online = { status: { outcome: 'ok' }, bitErrors: { outcome: 'ok', value: 3 } };
    const screen = {
      id: 0,
      offset: { x: 0, y: 0 },
      size: { width: 128, height: 64 },
      receivingCards: [
        { port: 0, connection: 1, x: 0, y: 0, width: 64, height: 64 },
        { port: 1, connection: 0, x: 64, y: 0, width: 64, height: 64 },
      ],
    };
    const client = {
      connection: { stream: { destroyed: false, once: vi.fn() } },
      getLedScreenConfiguration: vi.fn(),
      setLedScreenConfiguration: vi.fn(),
    };
    const player = {
      info: { sn: 'ABCD1234', address },
      client,
      ethernet: { host: address, id: 'login' },
      telemetryBusy: false,
      configurationBusy: false,
      cardProgress: undefined,
    };
    const read = (fields: object = {}) =>
      configuration('diagnose-ethernet', { path, connectionId: 'login', ...fields });
    const start = (expectedRevision: string, fields: object = {}) =>
      configuration('start-ethernet', {
        path,
        connectionId: 'login',
        expectedRevision,
        confirmReset: true,
        targets: [first],
        ...fields,
      });

    beforeEach(() => {
      player.info.address = address;
      player.ethernet = { host: address, id: 'login' };
      player.configurationBusy = false;
      player.telemetryBusy = false;
      client.connection.stream.destroyed = false;
      const controls: Map<string, unknown> = master['taurusControls'];
      controls.set(path, player);
      client.getLedScreenConfiguration.mockResolvedValue({ screens: [screen] });
      controller.diagnoseReceivingCard.mockResolvedValue(online);
      vi.mocked(withTaurusController).mockImplementation((_host, _client, run) =>
        run(controller as unknown as Parameters<typeof run>[0]),
      );
    });
    afterEach(() => {
      master.telemetry.cache.delete(path);
      master['taurusControls'].delete(path);
    });

    it('saves the preview across short Taurus sessions, only after confirmation and without reloading modules', async () => {
      enableCalibration();
      const session = { path, connectionId: 'login' };
      const state = (await (
        await configuration('taurus/read', session)
      ).json()) as ClassicTopologyState;
      const run = (stage: string, extra: object = {}) =>
        configuration('taurus/calibration', {
          ...session,
          expectedRevision: state.revision,
          targets: [first, second],
          stage,
          ...extra,
        });
      const token = await nextToken(await run('check'));
      expect(controller.restoreReceivingCardCalibration).not.toHaveBeenCalled();
      expect((await run('save', { token, confirmSave: true })).status).toBe(409);
      const preview = await nextToken(await run('load', { token }));
      expect(controller.restoreReceivingCardCalibration.mock.calls).toEqual([
        [first, { persist: false }],
        [second, { persist: false }],
      ]);
      expect((await run('save', { token: preview })).status).toBe(400);
      expect(
        (await run('save', { token: preview, confirmSave: true, targets: [second] })).status,
      ).toBe(409);
      expect(controller.persistReceivingCardCalibration).not.toHaveBeenCalled();
      const save = () => run('save', { token: preview, confirmSave: true });
      expect((await save()).status).toBe(200);
      expect((await save()).status).toBe(409);
      expect(controller.persistReceivingCardCalibration.mock.calls).toEqual([[first], [second]]);
      expect(controller.restoreReceivingCardCalibration).toHaveBeenCalledTimes(2);
      expect(withTaurusController).toHaveBeenCalled();
      expect(controller.readTopology).not.toHaveBeenCalled();
    });

    it('stops a Taurus preview after the layout changes during the module check', async () => {
      enableCalibration();
      const session = { path, connectionId: 'login' };
      const state = (await (
        await configuration('taurus/read', session)
      ).json()) as ClassicTopologyState;
      const run = (fields: object) =>
        configuration('taurus/calibration', {
          ...session,
          expectedRevision: state.revision,
          targets: [first],
          ...fields,
        });
      const token = await nextToken(await run({ stage: 'check' }));
      client.getLedScreenConfiguration
        .mockResolvedValueOnce({ screens: [screen] })
        .mockResolvedValueOnce({ screens: [{ ...screen, id: 2 }] });
      expect((await run({ stage: 'load', token })).status).toBe(409);
      expect(controller.restoreReceivingCardCalibration).not.toHaveBeenCalled();
      expect(controller.persistReceivingCardCalibration).not.toHaveBeenCalled();
    });

    it('rejects the legacy combined Taurus write and does not touch the cards', async () => {
      const result = await fetch(new URL('/taurus/calibration/apply', url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, targets: [first] }),
      });
      expect(result.status).toBe(409);
      expect(await result.text()).toContain('отдельно');
      expect(withTaurusController).not.toHaveBeenCalled();
    });

    it('re-reads and validates the player layout for SCR export, apply and rollback without TCP/5200', async () => {
      const current = {
        screens: [
          {
            ...screen,
            id: 0,
            type: 1,
            source: 1,
            columns: 2,
            rows: 1,
            portNumber: 2,
            portOrder: [0, 1],
            receivingCards: screen.receivingCards.map((card, column) => ({
              ...card,
              column,
              row: 0,
              connection: 0,
              xInPort: 0,
              yInPort: 0,
            })),
          },
        ],
      };
      let active = current;
      client.getLedScreenConfiguration.mockImplementation(() => active);
      client.setLedScreenConfiguration.mockImplementation(layout => {
        active = layout;
      });
      let backups: unknown;
      vi.mocked(localConfig.get).mockImplementation(key =>
        key === 'taurusConfigurationBackups' ? backups : undefined,
      );
      vi.mocked(localConfig.set).mockImplementation((key, value) => {
        if (key === 'taurusConfigurationBackups') backups = value;
      });
      const run = (op: string, fields: object = {}) =>
        configuration('taurus/' + op, { path, connectionId: 'login', ...fields });
      const initial = (await (await run('read')).json()) as ClassicTopologyState;
      expect(initial.backupAvailable).toBe(false);
      const exported = (await (
        await run('export-topology', { expectedRevision: initial.revision })
      ).json()) as { content: string };
      const file = { ...exported, filename: 'test.scr' };
      const preview = (await (
        await run('inspect-topology', { file })
      ).json()) as ClassicTopologyInspection;
      expect(preview.target).toEqual(initial.current);
      expect(preview.sourceRevision).toEqual(initial.revision);
      expect((await run('apply-topology', { file, expectedRevision: 'f'.repeat(64) })).status).toBe(
        409,
      );
      expect((await run('apply-card', { file, expectedRevision: 'f'.repeat(64) })).status).toBe(
        409,
      );
      expect(client.setLedScreenConfiguration).not.toHaveBeenCalled();
      const applied = (await (
        await run('apply-topology', { file, expectedRevision: initial.revision })
      ).json()) as ClassicTopologyState;
      expect(applied.backup?.layout).toEqual(initial.current);
      expect((await run('restore-topology', { expectedRevision: initial.revision })).status).toBe(
        409,
      );
      const restored = (await (
        await run('restore-topology', { expectedRevision: applied.revision })
      ).json()) as ClassicTopologyState;
      expect(restored.current).toEqual(initial.current);
      expect(restored.backupAvailable).toBe(false);
      expect(client.setLedScreenConfiguration).toHaveBeenCalledTimes(2);
      expect(controller.readTopology).not.toHaveBeenCalled();
      expect(withTaurusController).not.toHaveBeenCalled();
    });

    it('toggles Taurus mapping only through the current authenticated session', async () => {
      const toggle = (enabled: boolean, connectionId = 'login') =>
        fetch(new URL('/taurus/mapping', url), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, enabled, connectionId }),
        });
      expect((await toggle(true, 'previous')).status).toBe(409);
      expect(controller.setMapping).not.toHaveBeenCalled();
      expect((await toggle(true)).status).toBe(204);
      expect(player).toMatchObject({ mappingEnabled: true });
      controller.setMapping.mockRejectedValueOnce(new Error('no reply'));
      expect((await toggle(false)).status).toBe(502);
      expect(player).toMatchObject({ mappingEnabled: true });
      expect((await toggle(false)).status).toBe(204);
      expect(player).toMatchObject({ mappingEnabled: false });
      expect(client.getLedScreenConfiguration).not.toHaveBeenCalled();
    });

    it('probes only the Taurus layout, deduplicates addresses and preserves the physical map', async () => {
      client.getLedScreenConfiguration.mockResolvedValue({
        screens: [screen, { ...screen, id: 1 }],
      });
      controller.diagnoseReceivingCard
        .mockResolvedValueOnce(online)
        .mockResolvedValueOnce({ status: { outcome: 'timeout' } });
      const response = await read();
      expect(response.status).toBe(200);
      const report = (await response.json()) as ClassicEthernetReport;
      expect(report.revision).toMatch(/^[a-f0-9]{64}$/);
      expect(report.cards).toEqual([
        { target: first, status: 'ok', bitErrors: online.bitErrors },
        { target: second, status: 'timeout' },
      ]);
      expect(report.screens).toHaveLength(2);
      expect(report.screens?.[0].cabinets?.[1]).toMatchObject({ ...second, x: 64, y: 0 });
      expect(withTaurusController).toHaveBeenCalledWith(address, client, expect.any(Function));
      expect(controller.readTopology).not.toHaveBeenCalled();
      expect(controller.startBitErrorMeasurement).not.toHaveBeenCalled();
      expect(player.configurationBusy).toBe(false);
      expect(player.cardProgress).toBeUndefined();
      expect((await configuration('read', { path, connectionId: 'login' })).status).toBe(404);
    });

    it('requires the exact live session and an idle player', async () => {
      expect((await read({ path: 'taurus:*' })).status).toBe(404);
      expect((await read({ path: 'taurus:1234' })).status).toBe(404);
      expect((await read({ connectionId: 'old-login' })).status).toBe(409);
      player.telemetryBusy = true;
      expect((await read()).status).toBe(409);
      player.telemetryBusy = false;
      player.configurationBusy = true;
      expect((await read()).status).toBe(409);
      player.configurationBusy = false;
      player.info.address = '192.0.2.3';
      expect((await read()).status).toBe(409);
      player.info.address = address;
      client.connection.stream.destroyed = true;
      expect((await read()).status).toBe(409);
      expect(withTaurusController).not.toHaveBeenCalled();
      expect(client.getLedScreenConfiguration).not.toHaveBeenCalled();
    });

    it('blocks competing operations and releases the player after a failure', async () => {
      let reject!: (err: Error) => void;
      client.getLedScreenConfiguration.mockImplementationOnce(
        () =>
          new Promise((_, no) => {
            reject = no;
          }),
      );
      const pending = read();
      await vi.waitFor(() => expect(client.getLedScreenConfiguration).toHaveBeenCalled());
      try {
        expect((await read()).status).toBe(409);
        expect(() => master.telemetry(path)?.start({ selectors: new Set() })).toThrow(/занят/);
        await expect(master.inspectTaurusCalibration(path, [])).rejects.toMatchObject({
          status: 409,
        });
      } finally {
        reject(new Error('offline'));
      }
      expect((await pending).status).toBe(502);
      expect((await read()).status).toBe(200);
    });

    it('rejects unconfirmed, stale or unconfigured resets and checks all cards before the first reset', async () => {
      const { revision } = await (await read()).json();
      expect((await start(revision, { confirmReset: false })).status).toBe(400);
      expect((await start(revision, { targets: [{ ...first, port: 2 }] })).status).toBe(400);
      client.getLedScreenConfiguration.mockResolvedValueOnce({
        screens: [{ ...screen, offset: { x: 50, y: 0 } }],
      });
      expect((await start(revision)).status).toBe(409);
      controller.diagnoseReceivingCard
        .mockResolvedValueOnce(online)
        .mockResolvedValueOnce({ status: { outcome: 'timeout' } });
      expect((await start(revision, { targets: [first, second] })).status).toBe(502);
      expect(controller.startBitErrorMeasurement).not.toHaveBeenCalled();
      expect((await start(revision, { targets: [first, first] })).status).toBe(200);
      expect(controller.startBitErrorMeasurement.mock.calls).toEqual([[first]]);
    });

    it('never sends a reset after the session changes during preflight', async () => {
      const { revision } = await (await read()).json();
      controller.diagnoseReceivingCard.mockImplementationOnce(() => {
        player.ethernet = { id: 'reconnected', host: address };
        return online;
      });
      expect((await start(revision)).status).toBe(409);
      expect(controller.startBitErrorMeasurement).not.toHaveBeenCalled();
      expect(player.configurationBusy).toBe(false);
    });
  });

  describe('Classic Ethernet diagnostics', () => {
    const responsive = { outcome: 'ok', value: {} };
    const timeout = { outcome: 'timeout' } as const;
    const counter = { outcome: 'ok', value: 0 } as const;
    const notStarted = { outcome: 'unavailable', marker: 0xff } as const;
    const diagnose = (target: ClassicCardTarget, bitErrors: BitErrorProbe = counter) => ({
      target,
      status: responsive,
      bitErrors,
    });

    beforeEach(() => {
      controller.devices = [{ model: 20, mac: '00:12:34:56:78:9a', portCount: 4 }];
      controller.readTopology.mockResolvedValue(
        decodeScreenConfig(readFileSync(new URL('./fixtures/novastar-test.scr', import.meta.url))),
      );
      controller.diagnoseReceivingCard.mockImplementation((target: ClassicCardTarget) =>
        diagnose(target),
      );
    });

    async function readTopology() {
      const response = await configuration('read');
      expect(response.status).toBe(200);
      const { revision, current } = (await response.json()) as {
        revision: string;
        current: { targets: ClassicCardTarget[] };
      };
      expect(revision).toMatch(/^[a-f0-9]{64}$/);
      expect(current.targets.length).toBeGreaterThanOrEqual(3);
      return { revision, targets: current.targets };
    }

    it('validates Classic addresses and does not authorize an incomplete module check', async () => {
      enableCalibration();
      const {
        revision: expectedRevision,
        targets: [first, second],
      } = await readTopology();
      const check = (targets: ClassicCardTarget[]) =>
        configuration('calibration', { stage: 'check', expectedRevision, targets });
      expect((await check([])).status).toBe(400);
      expect((await check([{ ...first, port: 255 }])).status).toBe(400);
      expect((await check([{ ...first, sender: 9 }])).status).toBe(400);
      expect(controller.inspectReceivingCardCalibration).not.toHaveBeenCalled();
      controller.inspectReceivingCardCalibration
        .mockResolvedValueOnce(inspectCard(first))
        .mockResolvedValueOnce({ target: second, flash: { status: 'module-fault', modules: [] } });
      const result = await check([first, first, second]);
      expect(result.status).toBe(200);
      expect(await result.json()).not.toHaveProperty('token');
      expect(controller.inspectReceivingCardCalibration.mock.calls).toEqual([[first], [second]]);
      expect(
        (
          await configuration('calibration', {
            stage: 'load',
            expectedRevision,
            targets: [first, second],
          })
        ).status,
      ).toBe(409);
      expect(controller.restoreReceivingCardCalibration).not.toHaveBeenCalled();
    });

    it('rechecks all Classic cards and refuses a changed checksum before the first flash write', async () => {
      enableCalibration();
      const {
        revision: expectedRevision,
        targets: [first, second],
      } = await readTopology();
      const run = (fields: object) =>
        configuration('calibration', { expectedRevision, targets: [first, second], ...fields });
      const token = await nextToken(await run({ stage: 'check' }));
      const preview = await nextToken(await run({ stage: 'load', token }));
      controller.inspectReceivingCardCalibration
        .mockResolvedValueOnce(inspectCard(first))
        .mockResolvedValueOnce(inspectCard(second, 2));
      const save = () => run({ stage: 'save', token: preview, confirmSave: true });
      expect((await save()).status).toBe(409);
      expect((await save()).status).toBe(409);
      expect(controller.persistReceivingCardCalibration).not.toHaveBeenCalled();
    });

    it('stops a Classic flash save on timeout, reports completed cards and blocks replay', async () => {
      enableCalibration();
      const {
        revision: expectedRevision,
        targets: [first, second, third],
      } = await readTopology();
      const run = (fields: object) =>
        configuration('calibration', {
          expectedRevision,
          targets: [first, second, third],
          ...fields,
        });
      const token = await nextToken(await run({ stage: 'check' }));
      const preview = await nextToken(await run({ stage: 'load', token }));
      controller.persistReceivingCardCalibration
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('timeout'));
      const save = () => run({ stage: 'save', token: preview, confirmSave: true });
      const result = await save();
      expect(result.status).toBe(502);
      expect(await result.text()).toContain('1 из 3');
      expect((await save()).status).toBe(409);
      expect(controller.persistReceivingCardCalibration.mock.calls).toEqual([[first], [second]]);
      expect(controller.restoreReceivingCardCalibration).toHaveBeenCalledTimes(3);
      expect(controller.configurationBusy).toBe(false);
    });

    it('reads counters without resetting them and separates counter failures from card failures', async () => {
      const { revision, targets } = await readTopology();
      const [healthy, counterTimeout, cardTimeout] = targets;
      controller.diagnoseReceivingCard
        .mockReturnValueOnce(diagnose(healthy))
        .mockReturnValueOnce(diagnose(counterTimeout, timeout))
        .mockReturnValueOnce({ target: cardTimeout, status: timeout });

      const response = await configuration('diagnose-ethernet');
      expect(response.status).toBe(200);
      const report = (await response.json()) as ClassicEthernetReport;
      expect(report.revision).toBe(revision);
      expect(report.cards).toEqual([
        { target: healthy, status: 'ok', bitErrors: counter },
        { target: counterTimeout, status: 'ok', bitErrors: timeout },
        { target: cardTimeout, status: 'timeout' },
        ...targets.slice(3).map(target => ({ target, status: 'ok', bitErrors: counter })),
      ]);
      expect(controller.diagnoseReceivingCard.mock.calls).toEqual(
        targets.map(target => [target, { bitErrors: true }]),
      );
      expect(controller.startBitErrorMeasurement).not.toHaveBeenCalled();
    });

    it('requires explicit confirmation and a current revision before probing selected cards', async () => {
      const {
        revision,
        targets: [target],
      } = await readTopology();
      for (const confirmReset of [undefined, false, 'true']) {
        const response = await configuration('start-ethernet', {
          targets: [target],
          confirmReset,
          expectedRevision: revision,
        });
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          message: expect.stringContaining('Подтвердите'),
        });
      }
      const request = { targets: [target], confirmReset: true };
      expect((await configuration('start-ethernet', request)).status).toBe(400);
      controller.devices = [{ model: 20, mac: '00:12:34:56:78:9b', portCount: 4 }];
      const stale = await configuration('start-ethernet', {
        ...request,
        expectedRevision: revision,
      });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ code: 'stale_topology' });
      expect(controller.diagnoseReceivingCard).not.toHaveBeenCalled();
      expect(controller.startBitErrorMeasurement).not.toHaveBeenCalled();
    });

    it('rejects empty, malformed and out-of-topology target selections before any reset', async () => {
      const {
        revision,
        targets: [target],
      } = await readTopology();
      for (const targets of [
        [],
        [null],
        [{ ...target, port: -1 }],
        [target, { ...target, sender: 254 }],
      ]) {
        const response = await configuration('start-ethernet', {
          targets,
          confirmReset: true,
          expectedRevision: revision,
        });
        expect(response.status).toBe(400);
      }
      expect(controller.startBitErrorMeasurement).not.toHaveBeenCalled();
    });

    it.each([
      ['unresponsive card', { status: timeout }],
      ['timed-out counter', { status: responsive, bitErrors: timeout }],
      [
        'unknown counter marker',
        { status: responsive, bitErrors: { outcome: 'unavailable', marker: 0xfe } },
      ],
    ])(
      'refuses a reset for %s without resetting a previously checked card',
      async (_label, failure) => {
        const {
          revision,
          targets: [healthy, failed],
        } = await readTopology();
        controller.diagnoseReceivingCard
          .mockReturnValueOnce(diagnose(healthy))
          .mockReturnValueOnce({ target: failed, ...failure });
        const response = await configuration('start-ethernet', {
          targets: [healthy, failed],
          confirmReset: true,
          expectedRevision: revision,
        });
        expect(response.status).toBe(502);
        expect(await response.json()).toMatchObject({
          message: expect.stringContaining('Счётчики не сброшены'),
        });
        expect(controller.diagnoseReceivingCard).toHaveBeenCalledTimes(2);
        expect(controller.startBitErrorMeasurement).not.toHaveBeenCalled();
      },
    );

    it('preflights all unique targets and resets each once, including a card with marker 0xff', async () => {
      const {
        revision,
        targets: [first, second],
      } = await readTopology();
      controller.diagnoseReceivingCard.mockReturnValueOnce(diagnose(first, notStarted));
      controller.startBitErrorMeasurement.mockImplementation(() => {
        expect(controller.diagnoseReceivingCard.mock.calls).toEqual(
          [first, second].map(target => [target, { bitErrors: true }]),
        );
      });
      const response = await configuration('start-ethernet', {
        targets: [first, second, first],
        confirmReset: true,
        expectedRevision: revision,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ started: 2 });
      expect(controller.startBitErrorMeasurement.mock.calls).toEqual([[first], [second]]);
    });

    it('reports the confirmed count after a reset failure and stops without retrying', async () => {
      const {
        revision,
        targets: [first, second, third],
      } = await readTopology();
      controller.startBitErrorMeasurement
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('timeout'));
      const response = await configuration('start-ethernet', {
        targets: [first, second, third],
        confirmReset: true,
        expectedRevision: revision,
      });
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({
        message: expect.stringMatching(/Счётчик мог сброситься.*Подтверждено 1 из 3/),
      });
      expect(controller.startBitErrorMeasurement.mock.calls).toEqual([[first], [second]]);
    });
  });

  it('keeps Ethernet diagnostics out of an active telemetry poll', async () => {
    let finish!: () => void;
    const run = vi.spyOn(NovastarLoader.prototype, 'run').mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = () => resolve([]);
        }),
    );
    try {
      expect((await telemetry()).status).toBe(200);
      expect((await configuration('diagnose-ethernet')).status).toBe(409);
      expect((await telemetry()).status).toBe(409);
      expect(run).toHaveBeenCalledOnce();
      expect(controller.readTopology).not.toHaveBeenCalled();
    } finally {
      finish?.();
      run.mockRestore();
    }
    await vi.waitFor(() => expect(controller.isBusy).toBe(false));
  });

  it('blocks configuration until all concurrent brightness writes have finished', async () => {
    const gate = Promise.withResolvers<void>();
    controller.WriteBrightness.mockReturnValueOnce(gate.promise);
    const pending = put('brightness', 40, -1);
    await vi.waitFor(() => expect(controller.WriteBrightness).toHaveBeenCalledOnce());
    try {
      expect((await put('brightness', 45, -1)).status).toBe(200);
      expect((await configuration('read')).status).toBe(409);
      expect(controller.readTopology).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
    }
    expect((await pending).status).toBe(200);
    await expect(
      master.withClassicConfiguration(device, 'connection-1', async () => true),
    ).resolves.toBe(true);
  });

  it('reads the classic topology over HTTP and rejects stale or overlapping configuration operations', async () => {
    const topology = decodeScreenConfig(
      readFileSync(new URL('./fixtures/novastar-test.scr', import.meta.url)),
    );
    let release!: () => void;
    controller.readTopology.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          release = () => resolve(topology);
        }),
    );
    const pending = configuration('read');
    await vi.waitFor(() => expect(controller.readTopology).toHaveBeenCalledOnce());
    try {
      expect((await configuration('apply-card')).status).toBe(409);
      expect((await telemetry()).status).toBe(409);
      expect((await mapping({ path: device, enabled: true })).status).toBe(409);
      expect((await put('brightness', 42, -1)).status).toBe(409);
    } finally {
      release();
    }
    const response = await pending;
    expect(response.status).toBe(200);
    expect(
      ((await response.json()) as ClassicTopologyState).current.targets.length,
    ).toBeGreaterThan(0);
    expect((await configuration('apply-topology', { connectionId: 'previous' })).status).toBe(409);
    expect(controller.readTopology).toHaveBeenCalledOnce();
  });

  it('rejects missing and stale SCR revisions over HTTP without writing or restoring', async () => {
    const bytes = readFileSync(new URL('./fixtures/novastar-test.scr', import.meta.url));
    const file = { filename: 'screen.scr', content: bytes.toString('base64') };
    const config = decodeScreenConfig(bytes);
    controller.devices = [{ model: 20, mac: '00:12:34:56:78:9a', portCount: 4 }];
    controller.readTopology.mockResolvedValue(config);
    for (const operation of ['apply-topology', 'restore-topology', 'export-cards']) {
      expect((await configuration(operation, { file })).status).toBe(400);
      expect((await configuration(operation, { file, expectedRevision: 42 })).status).toBe(400);
    }
    expect(controller.readTopology).not.toHaveBeenCalled();
    const { revision } = await (await configuration('read')).json();
    const preview = (await (
      await configuration('inspect-topology', { file })
    ).json()) as ClassicTopologyInspection;
    expect(preview.sourceRevision).toMatch(/^[a-f0-9]{64}$/);
    expect(preview.sourceRevision).toBe(revision);
    controller.devices = [{ model: 20, mac: '00:12:34:56:78:9b', portCount: 4 }];
    for (const operation of ['apply-topology', 'restore-topology', 'export-cards']) {
      const conflict = await configuration(operation, { file, expectedRevision: revision });
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({ code: 'stale_topology' });
    }
    expect(controller.restoreOscfg).not.toHaveBeenCalled();
    expect(controller.configurationBusy).toBe(false);
  });

  it('requires file contents from the operator for classic configuration requests', async () => {
    const result = await configuration('inspect-card', { filename: '/tmp/config.ncp' });
    expect(result.status).toBe(400);
    expect(((await result.json()) as { message: string }).message).toContain('файл');
    const invalid = await configuration('inspect-topology', {
      file: { filename: 'file.scr', content: 'invalid!' },
    });
    expect(invalid.status).toBe(400);
    expect(controller.readTopology).not.toHaveBeenCalled();
  });

  it('accepts explicit mapping off with empty receiver topology and reports only acknowledged commands', async () => {
    const changed = vi.fn();
    master.on('change', changed);
    try {
      expect((await mapping({ path: device, enabled: false })).status).toBe(204);
      expect(controller.setMapping).toHaveBeenCalledExactlyOnceWith(false);
      controller.setMapping.mockRejectedValueOnce(new Error('timeout'));
      expect((await mapping({ path: device, enabled: true })).status).toBe(502);
      expect(controller.mappingEnabled).toBe(false);
      expect(changed).toHaveBeenCalledExactlyOnceWith(device, { mappingEnabled: false });
    } finally {
      master.off('change', changed);
    }
  });

  it('rejects invalid mapping requests before issuing a command', async () => {
    for (const body of [
      { enabled: true },
      { path: device },
      { path: device, enabled: 1 },
      { path: 'taurus:*', enabled: false },
    ]) {
      expect((await mapping(body)).status).toBe(400);
    }
    expect((await mapping({ path: 'missing', enabled: true })).status).toBe(404);
    controller.session.connection.isConnected = false;
    expect((await mapping({ path: device, enabled: false })).status).toBe(409);
    expect(controller.setMapping).not.toHaveBeenCalled();
  });

  it('rejects concurrent commands and ignores a late acknowledgement after disconnect', async () => {
    let finish!: () => void;
    controller.setMapping.mockReturnValueOnce(
      new Promise<void>(resolve => {
        finish = resolve;
      }),
    );
    const first = master.setMapping(device, true);
    expect((await mapping({ path: device, enabled: false })).status).toBe(409);
    master['disconnectHandler'](device);
    expect((await mapping({ path: device, enabled: false })).status).toBe(204);
    finish();
    await expect(first).rejects.toMatchObject({ status: 409 });
    expect(controller.mappingEnabled).toBe(false);
  });

  describe('acknowledged Classic writes', () => {
    const changed = vi.fn();
    const rgbv = { overall: 80, red: 80, green: 70, blue: 60, vRed: 0 };
    beforeEach(() => {
      controller.screens = [{}];
      master.on('screen', changed);
    });
    afterEach(() => {
      master.off('screen', changed);
      devices.set(device, controller);
    });

    describe.each([
      ['gamma', controller.WriteGamma, controller.ReadFirstGamma, 2.2, 1.8],
      ['mode', controller.WriteDisplayMode, controller.ReadFirstDisplayMode, 2, 0],
      [
        'rgbv',
        controller.WriteRGBVBrightness,
        controller.ReadFirstRGBVBrightness,
        rgbv,
        { ...rgbv, red: 0 },
      ],
    ] as const)('%s', (route, write, read, value, actual) => {
      it('publishes the requested value only after an acknowledgement', async () => {
        expect((await put(route, value)).status).toBe(200);
        expect(write).toHaveBeenCalledExactlyOnceWith(value, 0);
        expect(changed).toHaveBeenCalledExactlyOnceWith({ path: device, screen: 0 }, route, value);
        expect(read).not.toHaveBeenCalled();
      });

      it.each([
        [false, 502],
        [null, 504],
      ] as const)('reports %s and only publishes the fresh reading', async (result, status) => {
        write.mockResolvedValueOnce(result);
        read.mockResolvedValueOnce(actual);
        const response = await put(route, value);
        expect(response.status).toBe(status);
        expect(await response.text()).toBe(
          status === 502 ? 'Запись не подтверждена' : 'Нет ответа контроллера',
        );
        expect(read).toHaveBeenCalledExactlyOnceWith(0);
        expect(changed).toHaveBeenCalledExactlyOnceWith({ path: device, screen: 0 }, route, actual);
      });

      it('does not send to an absent, disconnected or empty target', async () => {
        devices.delete(device);
        expect((await put(route, value)).status).toBe(404);
        devices.set(device, controller);
        controller.session.connection.isConnected = false;
        expect((await put(route, value)).status).toBe(409);
        controller.session.connection.isConnected = true;
        controller.GetScreenAllPort.mockReturnValueOnce([]);
        expect((await put(route, value)).status).toBe(409);
        expect(write).not.toHaveBeenCalled();
        expect(read).not.toHaveBeenCalled();
        expect(changed).not.toHaveBeenCalled();
      });

      it('keeps transport details in the log and preserves the original error if reading fails', async () => {
        const failure = new Error('device write failed');
        write.mockRejectedValueOnce(failure);
        read.mockRejectedValueOnce(new Error('read failed'));
        const response = await put(route, value);
        expect(response.status).toBe(500);
        expect(await response.text()).toBe('Ошибка передачи');
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(device),
          expect.objectContaining({ screen: 0, parameter: route, status: 500 }),
          failure,
        );
        expect(changed).not.toHaveBeenCalled();
      });

      it('ignores a reply from the previous connection', async () => {
        write.mockImplementationOnce(async () => {
          controller.configurationId = 'reconnected';
          return true;
        });
        expect((await put(route, value)).status).toBe(409);
        expect(read).not.toHaveBeenCalled();
        expect(changed).not.toHaveBeenCalled();
      });

      it('clears only the cache for explicit null', async () => {
        expect((await put(route, null)).status).toBe(200);
        expect(write).not.toHaveBeenCalled();
        expect(changed).toHaveBeenCalledExactlyOnceWith({ path: device, screen: 0 }, route, null);
      });
    });

    it('distinguishes a missing value from an explicit reset', async () => {
      expect((await put('mode', undefined)).status).toBe(400);
      expect(controller.WriteDisplayMode).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
    });

    it('reports a partial write through the real screen writer and skips a missing readback', async () => {
      const trySetGamma = vi
        .fn()
        .mockResolvedValueOnce(ErrorType.Succeeded)
        .mockResolvedValueOnce(null);
      const tryReadGamma = vi.fn().mockResolvedValue(null);
      const ctrl = new ScreenConfigurator({
        connection: { isConnected: true },
        trySetGamma,
        tryReadGamma,
      } as unknown as SessionAPI);
      const screens = [
        {
          Type: LEDDisplyTypeEnum.StandardType,
          ScanBoardCols: 2,
          ScanBoardRows: 1,
          ScannerRegionList: [0, 1].map(PortIndex => ({
            SenderIndex: 0,
            PortIndex,
            ConnectIndex: 0,
            Width: 64,
            Height: 64,
          })),
        },
      ] as LEDDisplayInfo[];
      vi.spyOn(ctrl, 'screens', 'get').mockReturnValue(screens);
      devices.set(device, ctrl);
      expect((await put('gamma', 2.2)).status).toBe(502);
      expect(trySetGamma).toHaveBeenCalledTimes(2);
      expect(tryReadGamma).toHaveBeenCalledTimes(2);
      expect(changed).not.toHaveBeenCalled();
    });

    it('does not let a delayed recovery read overwrite the next successful command', async () => {
      const late = Promise.withResolvers<number>();
      controller.WriteGamma.mockResolvedValueOnce(false);
      controller.ReadFirstGamma.mockReturnValueOnce(late.promise);
      expect((await put('gamma', 2.1)).status).toBe(502);
      expect((await put('gamma', 2.5)).status).toBe(200);
      late.resolve(1.8);
      await new Promise(resolve => setImmediate(resolve));
      expect(changed).toHaveBeenCalledExactlyOnceWith({ path: device, screen: 0 }, 'gamma', 2.5);
    });

    it('discards a delayed reading if a new controller has the same address', async () => {
      const late = Promise.withResolvers<number>();
      controller.WriteGamma.mockResolvedValueOnce(null);
      controller.ReadFirstGamma.mockReturnValueOnce(late.promise);
      expect((await put('gamma', 2.1)).status).toBe(504);
      devices.set(device, { ...controller });
      late.resolve(1.8);
      await new Promise(resolve => setImmediate(resolve));
      expect(changed).not.toHaveBeenCalled();
    });

    it('checks the individual screens after an unconfirmed broadcast, even if one read fails', async () => {
      controller.screens.push({});
      controller.WriteDisplayMode.mockResolvedValueOnce(false);
      controller.ReadFirstDisplayMode.mockRejectedValueOnce(
        new Error('read failed'),
      ).mockResolvedValueOnce(0);
      expect((await put('mode', 2, -1)).status).toBe(502);
      expect(controller.ReadFirstDisplayMode.mock.calls).toEqual([[0], [1]]);
      expect(changed).toHaveBeenCalledExactlyOnceWith({ path: device, screen: 1 }, 'mode', 0);
    });
  });

  it.each([
    ['mode', controller.WriteDisplayMode, 1],
    ['gamma', controller.WriteGamma, 2],
    [
      'rgbv',
      controller.WriteRGBVBrightness,
      { overall: 80, red: 80, green: 70, blue: 60, vRed: 0 },
    ],
    ['brightness', controller.WriteBrightness, 42],
  ] as const)('checks the %s target before sending a command', async (route, write, value) => {
    const pending = await put(route, value, 0);
    expect(pending.status).toBe(409);
    expect(await pending.text()).toContain('Топология');
    controller.screens = [{}];
    expect((await put(route, value, 1)).status).toBe(400);
    expect(write).not.toHaveBeenCalled();
    expect((await put(route, value, 0)).status).toBe(200);
    expect(write).toHaveBeenCalledExactlyOnceWith(value, 0);
  });

  it.each([-2, 0.5, '0', null])(
    'rejects invalid index %s even with empty topology',
    async index => {
      expect((await put('mode', 1, index)).status).toBe(400);
      expect(controller.WriteDisplayMode).not.toHaveBeenCalled();
    },
  );

  it('keeps the existing default targets and explicit broadcast with empty topology', async () => {
    expect((await put('mode', 1)).status).toBe(409);
    expect((await put('mode', 1, -1)).status).toBe(200);
    expect(controller.WriteDisplayMode).toHaveBeenCalledExactlyOnceWith(1, -1);
    expect((await put('brightness', 25)).status).toBe(200);
    expect(controller.WriteBrightness).toHaveBeenCalledExactlyOnceWith(25, -1);
  });

  it('clears cached state without sending a command when the topology is empty', async () => {
    const onScreen = vi.fn();
    master.once('screen', onScreen);
    try {
      expect((await put('gamma', null, 0)).status).toBe(200);
      expect(controller.WriteGamma).not.toHaveBeenCalled();
      expect(onScreen).toHaveBeenCalledExactlyOnceWith({ path: device, screen: 0 }, 'gamma', null);
    } finally {
      master.off('screen', onScreen);
    }
  });

  it('preserves server errors from the hardware transport', async () => {
    controller.WriteBrightness.mockRejectedValueOnce(new Error('transport failed'));
    expect((await put('brightness', 25)).status).toBe(500);
  });

  it('checks one group acknowledgement per brightness value and reports a missed reply', async () => {
    const writes: Packet[] = [];
    const stream = new Duplex({
      read() {},
      write(bytes, _encoding, done) {
        const request = new Packet(bytes);
        writes.push(request);
        done();
        if (writes.length === 3) return;
        const response = new Packet(Packet.baseSize);
        Object.assign(response, {
          head: RESPONSE,
          destination: request.source,
          serno: request.serno,
          address: request.address,
          deviceType: request.deviceType,
          io: request.io,
          ack: writes.length === 1 ? ErrorType.Succeeded : ErrorType.UnknownCommand,
        });
        Packet.crc(response, true);
        stream.push(Packet.raw(response));
      },
    });
    const connection = new Connection(stream, { timeout: 100 });
    devices.set(device, new ScreenConfigurator(connection));
    try {
      expect((await put('brightness', 100)).status).toBe(200);
      expect((await put('brightness', 20)).status).toBe(502);
      expect((await put('brightness', 0)).status).toBe(504);
      expect(writes.map(p => [p.destination, p.port, p.rcvIndex, ...p.data])).toEqual([
        [0xff, 0xff, 0xffff, 255],
        [0xff, 0xff, 0xffff, 51],
        [0xff, 0xff, 0xffff, 0],
      ]);
    } finally {
      master['removeController'](device);
      connection.close();
      devices.set(device, controller);
    }
  });

  it('reports the first interrupted broadcast through the real screen and codec packages', async () => {
    const stream = new Duplex({
      read: vi.fn(),
      write(_chunk, _encoding, done) {
        setImmediate(() => done(new Error('device write failed')));
      },
    });
    const connection = new Connection(stream);
    devices.set(device, new ScreenConfigurator(connection));
    try {
      const response = await put('brightness', 25);
      expect(response.status).toBe(500);
      expect(await response.text()).toBe('device write failed');
    } finally {
      connection.close();
      devices.set(device, controller);
    }
  });
});

describe('NovaStar Classic brightness readback', () => {
  const second = '192.0.2.2:5200';
  const changed = vi.fn();
  const reply = (overall: number) => ({
    ack: ErrorType.Succeeded,
    data: Buffer.from([overall, 1, 2, 3, 4]),
  });
  const write = (screen: number, path = device) => master.setBrightness({ path, screen }, 40);

  function connect(path = device) {
    const read = vi.fn(
      async (_sender: number, port: number): Promise<ReturnType<typeof reply> | null> =>
        reply(port * 51),
    );
    const send = vi.fn().mockResolvedValue(undefined);
    const session = { SetGlobalBrightness: send, tryReadAllBrightnessInfo: read };
    const ctrl = new ScreenConfigurator(session as unknown as SessionAPI);
    const screens = [0, 1].map(PortIndex => ({
      Type: LEDDisplyTypeEnum.StandardType,
      ScanBoardCols: 1,
      ScanBoardRows: 1,
      ScannerRegionList: [{ SenderIndex: 0, PortIndex, ConnectIndex: 0, Width: 64, Height: 64 }],
    })) as LEDDisplayInfo[];
    vi.spyOn(ctrl, 'screens', 'get').mockReturnValue(screens);
    devices.set(path, ctrl);
    return { read, send, screens };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    changed.mockClear();
    master.on('screen', changed);
  });

  afterEach(() => {
    master.off('screen', changed);
    master['removeController'](device);
    master['removeController'](second);
    vi.useRealTimers();
  });

  it('pauses readback during overlapping writes, even when the last reply fails', async () => {
    const { read, send } = connect();
    await write(0);
    await vi.advanceTimersByTimeAsync(999);
    const gate = Promise.withResolvers<void>();
    send.mockReturnValueOnce(gate.promise);
    const slow = write(0);
    await write(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(read).not.toHaveBeenCalled();
    gate.reject(new Error('timeout'));
    await expect(slow).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(1000);
    expect(read.mock.calls.map(([, port]) => port)).toEqual([0, 1]);
  });

  it('reads actual RGBV once per screen one second after the last write, including zero', async () => {
    const { read, send } = connect();
    await write(0);
    await vi.advanceTimersByTimeAsync(500);
    await write(1);
    await write(0);
    expect(send).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(999);
    expect(read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(read.mock.calls.map(([, port]) => port)).toEqual([0, 1]);
    expect(changed.mock.calls).toEqual([
      [{ path: device, screen: 0 }, 'rgbv', { overall: 0, red: 1, green: 2, blue: 3, vRed: 4 }],
      [{ path: device, screen: 1 }, 'rgbv', { overall: 51, red: 1, green: 2, blue: 3, vRed: 4 }],
    ]);
  });

  it.each([
    [-1, 1],
    [1, -1],
  ])('combines screens %i and %i into one full read', async (a, b) => {
    const { read } = connect();
    await write(a);
    await write(b);
    await vi.advanceTimersByTimeAsync(1000);
    expect(read.mock.calls.map(([, port]) => port)).toEqual([0, 1]);
  });

  it('keeps timers independent and resolves a broadcast against the available topology', async () => {
    const { screens, read } = connect();
    const topology = screens.splice(0);
    const other = connect(second);
    await write(-1);
    await vi.advanceTimersByTimeAsync(500);
    screens.push(...topology);
    await write(1, second);
    await vi.advanceTimersByTimeAsync(500);
    expect(read).toHaveBeenCalledTimes(2);
    expect(other.read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(other.read).toHaveBeenCalledExactlyOnceWith(0, 1, 0);
  });

  it('continues after a failed read and leaves missing replies unpublished', async () => {
    const { read } = connect();
    read.mockRejectedValueOnce(new Error('read failed'));
    await write(-1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledExactlyOnceWith(
      { path: device, screen: 1 },
      'rgbv',
      expect.anything(),
    );
    read.mockResolvedValueOnce(null);
    await write(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('does not start a read after a failed send or a disconnect', async () => {
    const { read, send } = connect();
    send.mockRejectedValueOnce(new Error('transport failed'));
    await expect(write(0)).rejects.toThrow('transport failed');
    await vi.advanceTimersByTimeAsync(1000);
    await write(1);
    master['disconnectHandler'](device);
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).not.toHaveBeenCalled();
  });

  it('discards an in-flight reply and stops reading when the controller is replaced', async () => {
    const { read } = connect();
    const pending = Promise.withResolvers<ReturnType<typeof reply>>();
    read.mockReturnValueOnce(pending.promise);
    await write(-1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(1);
    connect();
    pending.resolve(reply(255));
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
  });

  it('serializes a new read behind a slow one and suppresses the obsolete value', async () => {
    const { read } = connect();
    const pending = Promise.withResolvers<ReturnType<typeof reply>>();
    read.mockReturnValueOnce(pending.promise);
    await write(0);
    await vi.advanceTimersByTimeAsync(1000);
    await write(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(1);
    pending.resolve(reply(255));
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledExactlyOnceWith(
      { path: device, screen: 0 },
      'rgbv',
      expect.objectContaining({ overall: 0 }),
    );
  });
});
