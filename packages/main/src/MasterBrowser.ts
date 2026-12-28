import {
  getMatchingTaurusSerials,
  getTaurusPath,
  isTaurusPath,
  type Novastar,
  type Screen,
  type ScreenId,
  TAURUS_ALL_PATH,
  type TaurusDisplayMode,
  type TaurusVideoSourceName,
} from '/@common/novastar';
import { formatNcpCardModel, formatReceivingCardModel } from '/@common/receivingCardModel';
import { asyncSerial, delay, notEmpty, reIPv4 } from '/@common/helpers';
import type { CabinetProgress } from '/@common/novastarPoll';
import type { CabinetInfo, NovastarTelemetry } from '/@common/helpers';
import type { ClassicTopologyState } from '/@common/classicTopology';
import { invalidateCalibration } from './cardCalibration';
import { readTaurusLayout, summarizeTaurus, type TaurusLayout } from './taurusLayout';
import type { ClassicCardProgress } from '/@common/classicReceivingCard';
import type {
  TaurusCalibrationTarget,
  TaurusFirmwareApplyResult,
  TaurusFirmwareProgress,
  TaurusNcpProgress,
  TaurusNcpTarget,
} from '/@common/taurusConfiguration';

import debugFactory from 'debug';

import { createHash, randomUUID } from 'crypto';
import { connect, Socket as TcpSocket } from 'net';
import dgram, { type Socket } from 'dgram';
import { networkInterfaces } from 'os';
import type { Duplex } from 'node:stream';
import pathModule from 'node:path';
import flatten from 'lodash/flatten';

import { Connection, Request, ResponseError, series, TimeoutError } from '@novastar/codec';
import { findUsbDevices, usb, watchUsbDevices } from '@novastar/usb';
import AddressMapping from '@novastar/native/AddressMapping';
import { findNetDevices, MULTICAST_ADDRESS, net, REQ, UDP_PORT } from '@novastar/net';
import {
  loadNcpConfig,
  type NcpCabinetConfig,
  type NcpSendOptions,
  type NcpTarget,
  reorderNcpDataGroupBlocks,
  ScreenConfigurator,
  sendNcpCabinetConfig,
} from '@novastar/screen';
import {
  discoverTaurusPlayers,
  TAURUS_FTP_PORT,
  TaurusClient,
  type TaurusLedScreenConfiguration,
  type TaurusPlayerInfo,
  TaurusResponseError,
  TaurusVideoMode,
  TaurusVideoSource,
  uploadTaurusFile,
} from '@novastar/taurus';
import memoize from 'lodash/memoize';
import { TypedEmitter } from 'tiny-typed-emitter';

import { CharonMaster } from './charonMaster';
import { supportsScreenCheck } from './novastarScreenCheck';
import NovastarLoader from './NovastarLoader';
import TaurusTelemetryLoader from './TaurusTelemetryLoader';
import ExternalBroadcastDetection from './externalBroadcastDetection';
import { macTaurusSerial } from './localNovastarTransport';
import type { RndisSession } from './taurusRndis/session';
import { discoverLicensedTaurus } from './licensedTaurusDiscovery';
import { probeGmibAddress } from './remoteGmib';
import { getAddressesForScreen, getScreens } from './screen';
import {
  getTaurusNcpTargets,
  inspectTaurusNcp,
  loadTaurusNcpFirmware,
  validateTaurusNcpFilename,
} from './taurusNcp';
import { withTaurusController } from './taurusController';
import { inspectTaurusScr, writeAndVerifyTaurusConfiguration } from './taurusScr';
import localConfig from './localConfig';
import { hasLicenseCapability, requireLicenseCapability } from './licenseState';
import {
  createWindowsMdnsFirewallCommands,
  type WindowsMdnsFirewallWarning,
} from './windowsFirewall';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:master`);
const BROADCAST_DETECTION_DELAY_MS = 10000;
const BRIGHTNESS_READBACK_DELAY_MS = 1000;
const TAURUS_HEARTBEAT_INTERVAL_MS = 10_000;

const getLocalAddresses = (): string[] =>
  Object.values(networkInterfaces())
    .flat()
    .filter(notEmpty)
    .map(info => info.address);

export const isLocalhost = (address: string) =>
  address === 'localhost' || getLocalAddresses().includes(address);
interface MasterBrowserEvents {
  novastarSourceChanged: () => void;
  add: (device: Novastar) => void;
  remove: (path: string) => void;
  update: (device: Novastar) => void;
  change: (path: string, update: Partial<Novastar>) => void;
  screen: <K extends keyof Screen>(screenId: ScreenId, key: K, value: Screen[K]) => void;
  illuminance: (address: string, value: number) => void;
  telemetry: (
    address: string,
    action: 'started' | 'finished' | 'progress',
    update?: CabinetProgress,
  ) => void;
  cabinet: (address: string, info: CabinetInfo) => void;
  open: () => void;
  close: () => void;
  broadcastDetected: (address?: string) => void;
  gmibDiscoveryBlocked: (warning: WindowsMdnsFirewallWarning) => void;
}

type Options = {
  dest?: string;
  interval?: number;
};

type Network = Options & {
  usbSerial?: string;
  usbAbort?: AbortController;
  rndis?: RndisSession;
};

export class ScreenWriteTargetError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 502 | 504,
    message: string,
  ) {
    super(message);
  }
}

function getScreenWriteTarget(controller: SafeScreenConfigurator, screen: number): number {
  if (controller.configurationBusy) {
    throw new ScreenWriteTargetError(409, 'Выполняется настройка контроллера');
  }
  if (screen === -1) return screen;
  if (!Number.isSafeInteger(screen) || screen < 0) {
    throw new ScreenWriteTargetError(400, 'Индекс экрана должен быть целым числом от 0 или -1');
  }
  if (controller.screens.length === 0) {
    throw new ScreenWriteTargetError(409, 'Топология экрана ещё не загружена');
  }
  if (screen >= controller.screens.length) {
    throw new ScreenWriteTargetError(400, `Неизвестный индекс экрана: ${screen}`);
  }
  return screen;
}

type ScreenParameter = 'mode' | 'gamma' | 'rgbv';

type BrightnessReadback = {
  pending: Set<number>;
  timer?: NodeJS.Timeout;
  reading: boolean;
  writing: number;
};

class SafeScreenConfigurator extends ScreenConfigurator {
  #isBusy = 0;

  isSerial = false;

  mappingEnabled: boolean | null = null;

  mappingRequest?: symbol;

  configurationId = randomUUID();

  configurationBusy = false;

  telemetryBusy = false;

  sendClassicNcp = this.queue(
    (cabinet: NcpCabinetConfig, target: NcpTarget, options?: NcpSendOptions) =>
      sendNcpCabinetConfig(this.session, cabinet, target, options),
  );

  readStoredTopology = this.queue(() => this.reloadImpl(false));

  // NovaLCT NewSoftSpaceBasicAccessor.ReadVirtualMapAddrNewData reads this sender register.
  readTopologyVirtualMap = this.queue(async (sender: number) => {
    const request = new Request(AddressMapping.VirtualLenNewOccupancy, 'ReadTopologyVirtualMap');
    request.destination = sender;
    request.address = AddressMapping.VirtualMapAddrNew;
    const packet = await this.session.connection.send(request);
    return packet.data.length === 1 ? packet.data[0] : undefined;
  });

  safeReload(keepSenderOrder = false): Promise<void> {
    this.#isBusy += 1;
    // The usual reload starts by broadcasting SetSortOrder to all senders.
    return (keepSenderOrder ? this.readStoredTopology() : this.reload())
      .catch(err => debug(`error while reload ${(err as Error).message}`))
      .finally(() => {
        this.#isBusy -= 1;
      });
  }

  get isBusy() {
    return this.#isBusy > 0 || this.configurationBusy || this.telemetryBusy;
  }

  brightnessReadback?: BrightnessReadback;

  pollTimer?: NodeJS.Timeout;
}

type SerialPort = {
  socket: Duplex;
  connection?: Connection<Duplex>;
  nativeUsb?: boolean;
  timer?: NodeJS.Timeout;
  checking?: Promise<void>;
};

type TaurusControl = {
  rndis?: RndisSession;
  info: TaurusPlayerInfo;
  client?: TaurusClient;
  pendingClient?: TaurusClient;
  connecting?: Promise<void>;
  configurationBusy?: boolean;
  telemetryBusy?: boolean;
  ethernet?: { id: string; host: string };
  mappingEnabled?: boolean | null;
  cardProgress?: ClassicCardProgress;
  loginFailed?: boolean;
  brightness?: number;
  brightnessWrite?: Promise<void>;
  illuminance?: number;
  displayMode?: TaurusDisplayMode;
  currentVideoSource?: TaurusVideoSourceName;
  firmwareProgress?: TaurusFirmwareProgress;
  ncpProgress?: TaurusNcpProgress;
  timeout?: NodeJS.Timeout;
};

function assertTaurusIdle(control: TaurusControl) {
  if (control.telemetryBusy || control.configurationBusy || control.brightnessWrite)
    throw new ScreenWriteTargetError(409, 'Taurus занят');
}

class MasterBrowser extends TypedEmitter<MasterBrowserEvents> {
  readonly rank = Math.random();
  readonly charon = new CharonMaster();

  #unknownPath = new Set<string>();

  private gmibAddressSources = new Map<string, Set<string>>();

  private novastarControls = new Map<string, SafeScreenConfigurator>();

  // A later edit invalidates outstanding reads of the same parameter on that screen.
  private readonly screenWrites = new WeakMap<
    Screen['info'],
    Partial<Record<ScreenParameter, symbol>>
  >();

  // The USB bridge can stay connected while the sender has no power.
  private serialPorts = new Map<string, SerialPort>();

  private stopUsbWatch?: () => void;
  private usbTimer?: NodeJS.Timeout;

  private taurusControls = new Map<string, TaurusControl>();

  private broadcastDetector: Socket | undefined;

  private externalBroadcastDetection = new ExternalBroadcastDetection({
    delay: BROADCAST_DETECTION_DELAY_MS,
    isKnownAddress: address => this.isKnownGmibAddress(address),
    confirmExternalAddress: async address => !(await probeGmibAddress(address)),
    onDetected: address => {
      debug(`external NovaStar broadcast detected: ${address}`);
      this.emit('broadcastDetected', address);
    },
    onSuppressed: address => {
      debug(`GMIB ${address} responds to HTTP but was not discovered over mDNS`);
      if (process.platform === 'win32') {
        this.emit('gmibDiscoveryBlocked', {
          address,
          commands: createWindowsMdnsFirewallCommands(process.execPath),
        });
      }
    },
  });

  telemetry = memoize((address: string): NovastarTelemetry | undefined => {
    const controller = this.novastarControls.get(address);
    const taurusControl = this.taurusControls.get(address);
    if (taurusControl && !hasLicenseCapability('taurus')) return undefined;
    const taurusClient = taurusControl?.client;
    if (!controller && !taurusClient) {
      setTimeout(() => this.telemetry.cache.delete(address), 0);
      return undefined;
    }
    const clearTelemetry = () => {
      if (this.telemetry.cache.get(address) === telemetry) this.telemetry.cache.delete(address);
    };
    if (controller && !controller.isSerial)
      controller.session.connection.once('close', clearTelemetry);
    else taurusClient?.connection.stream.once('close', clearTelemetry);
    const loader = controller
      ? new NovastarLoader(controller)
      : new TaurusTelemetryLoader(taurusClient as TaurusClient);
    const telemetry: NovastarTelemetry = {
      start: options => {
        if (controller) {
          if (controller.isBusy || controller.mappingRequest)
            throw new ScreenWriteTargetError(409, 'Контроллер занят');
          controller.telemetryBusy = true;
        } else if (taurusControl) {
          if (
            taurusControl.client !== taurusClient ||
            this.taurusControls.get(address) !== taurusControl
          )
            throw new ScreenWriteTargetError(409, 'Соединение с Taurus изменилось');
          assertTaurusIdle(taurusControl);
          taurusControl.telemetryBusy = true;
        }
        const current = () =>
          controller
            ? this.novastarControls.get(address) === controller
            : this.taurusControls.get(address)?.client === taurusClient;
        const cabinetHandler = (info: CabinetInfo): void => {
          if (current()) this.emit('cabinet', address, info);
        };
        const onProgress = options.progress
          ? (update: CabinetProgress) => {
              if (current()) this.emit('telemetry', address, 'progress', update);
            }
          : undefined;
        loader.on('cabinet', cabinetHandler);
        this.emit('change', address, { isBusy: true });
        this.emit('telemetry', address, 'started');
        return loader.run({ selectors: options.selectors, onProgress }).finally(() => {
          loader.off('cabinet', cabinetHandler);
          if (controller) {
            controller.telemetryBusy = false;
            const current = this.novastarControls.get(address);
            if (current !== controller) {
              // Finish the old poll unless its replacement already started one.
              if (!current?.telemetryBusy) this.emit('telemetry', address, 'finished');
              return;
            }
          }
          if (taurusControl) {
            taurusControl.telemetryBusy = false;
            const current = this.taurusControls.get(address);
            if (current !== taurusControl) {
              if (!current?.telemetryBusy) this.emit('telemetry', address, 'finished');
              return;
            }
          }
          this.emit('telemetry', address, 'finished');
          this.emit('change', address, {
            isBusy: controller?.isBusy ?? Boolean(taurusControl?.configurationBusy),
          });
        });
      },
      cancel: () => loader.cancel(),
    };
    return telemetry;
  });

  private finder: NodeJS.Timeout | undefined;

  private network?: Network;

  private discovery?: Promise<void>;

  private sensors = new Map<string, number>();

  registerGmibAddresses(source: string, addresses: string[]): void {
    this.unregisterGmibAddresses(source);
    addresses
      .filter(address => reIPv4.test(address))
      .forEach(address => {
        const sources = this.gmibAddressSources.get(address) ?? new Set<string>();
        sources.add(source);
        this.gmibAddressSources.set(address, sources);
        this.externalBroadcastDetection.markKnown(address);
      });
  }

  unregisterGmibAddresses(source: string): void {
    this.gmibAddressSources.forEach((sources, address) => {
      sources.delete(source);
      if (sources.size === 0) this.gmibAddressSources.delete(address);
    });
  }

  private isKnownGmibAddress(address: string): boolean {
    return isLocalhost(address) || this.gmibAddressSources.has(address);
  }

  private emitBroadcastDetected(address: string): void {
    this.externalBroadcastDetection.observe(address);
  }

  private openHandler = (address: string) => {
    const session = net.sessions[address];
    debug(`open ${address}, session: ${session ? 'found' : 'missing'}`);
    if (!session) return;
    if (address.endsWith(':5200') && this.hasTaurusHost(address.slice(0, -5))) {
      session.close();
      return;
    }
    const existing = this.novastarControls.get(address);
    if (existing) {
      this.emit('change', address, { connected: true, configurationId: existing.configurationId });
    } else {
      const controller = new SafeScreenConfigurator(session);
      this.novastarControls.set(address, controller);
      this.emit('add', {
        path: address,
        isBusy: controller.isBusy,
        connected: true,
        mappingEnabled: controller.mappingEnabled,
        configurationId: controller.configurationId,
      });
      void this.reload(address, true);
      controller.pollTimer = setTimeout(() => {
        void this.updateState(address);
      }, 30000).unref();
    }
  };

  private hasNetDevice(address: string): boolean {
    const fullAddress = address.includes(':') ? address : `${address}:5200`;
    return this.novastarControls.has(fullAddress) || net.sessions[fullAddress] != null;
  }

  private hasTaurusHost(address: string): boolean {
    return [...this.taurusControls.values()].some(
      control => !control.rndis && control.info.address === address,
    );
  }

  private disconnectHandler = (address: string) => {
    const controller = this.novastarControls.get(address);
    if (controller) {
      clearTimeout(controller.brightnessReadback?.timer);
      controller.brightnessReadback = undefined;
      controller.mappingEnabled = null;
      controller.mappingRequest = undefined;
      controller.configurationId = randomUUID();
    }
    this.emit('change', address, {
      connected: false,
      mappingEnabled: null,
      configurationId: controller?.configurationId,
    });
  };

  private closeHandler = (address: string) => {
    this.removeController(address);
  };

  private removeController(address: string): void {
    const controller = this.novastarControls.get(address);
    if (!controller) return;
    clearTimeout(controller.pollTimer);
    clearTimeout(controller.brightnessReadback?.timer);
    this.clearTelemetry(address);
    this.sensors.delete(address);
    this.novastarControls.delete(address);
    this.emit('remove', address);
  }

  private clearTelemetry(address: string): void {
    const telemetry: NovastarTelemetry | undefined = this.telemetry.cache.get(address);
    void telemetry?.cancel();
    this.telemetry.cache.delete(address);
  }

  private handleTimeout(address: string, controller: SafeScreenConfigurator): void {
    if (controller.isSerial) this.removeController(address);
    else controller.session.close();
  }

  private async updateState(address: string): Promise<void> {
    const controller = this.novastarControls.get(address);
    if (!controller || (controller.isSerial && controller.isBusy)) return;
    const hasDVISignalIn = await controller.ReadHasDVISignalIn();
    if (this.novastarControls.get(address) !== controller) return;
    if (hasDVISignalIn == null) {
      this.handleTimeout(address, controller);
      return;
    }
    this.emit('change', address, { hasDVISignalIn });
    let attempts = this.sensors.get(address) ?? 3;
    if (attempts > 0) {
      const value = await controller.ReadFirstFuncCardLightSensor();
      if (this.novastarControls.get(address) !== controller) return;
      if (value != null) {
        this.emit('illuminance', address, value);
        attempts = 3;
      }
    }
    attempts -= 1;
    if (attempts <= -5) attempts = 1;
    this.sensors.set(address, attempts);

    if (!controller.isSerial) {
      controller.pollTimer = setTimeout(() => {
        void this.updateState(address);
      }, 30000).unref();
    }
  }

  async getNovastar(address: string, first = false): Promise<Novastar | undefined> {
    const controller = this.novastarControls.get(address);
    if (!controller) return undefined;
    try {
      const hasDVISignalIn = await controller.ReadHasDVISignalIn();
      if (this.novastarControls.get(address) !== controller) return undefined;
      if (hasDVISignalIn == null) {
        this.handleTimeout(address, controller);
        return undefined;
      }
      if (first) {
        this.emit('change', address, {
          path: address,
          info: controller.devices[0],
          hasDVISignalIn,
          isBusy: controller.isBusy,
          connected: true,
        });
      }
      const screens = controller.screens.map(info => ({ info }));
      void series(controller.screens, async (info, index) => {
        const screen: Screen = {
          info,
          mode: await controller.ReadFirstDisplayMode(index),
          rgbv: await controller.ReadFirstRGBVBrightness(index),
          gamma: await controller.ReadFirstGamma(index),
          chipType: await controller.ReadFirstChipType(index),
        };
        return screen;
      })
        .then(scrs => {
          if (this.novastarControls.get(address) === controller) {
            this.emit('change', address, { screens: scrs, isBusy: controller.isBusy });
          }
        })
        .catch(error => debug(`Screen properties unavailable for ${address}: ${error}`));
      return {
        path: address,
        info: controller.devices[0],
        screens,
        hasDVISignalIn,
        isBusy: true,
        connected: true,
        mappingEnabled: controller.mappingEnabled,
        configurationId: controller.configurationId,
        isSerial: controller.isSerial,
        ...(supportsScreenCheck(controller, address) && { screenCheckAvailable: true }),
      };
    } catch (err) {
      debug(`error while getNovastar: ${err}`);
      return undefined;
    }
  }

  async reload(address: string, first = false): Promise<void> {
    const taurus = this.taurusControls.get(address);
    if (taurus) {
      requireLicenseCapability('taurus');
      if (taurus.client) {
        this.emit('change', address, { isBusy: true });
        try {
          await this.updateTaurusState(address);
        } finally {
          this.emit('change', address, { isBusy: false });
        }
      } else {
        taurus.loginFailed = false;
        await this.connectTaurus(address).catch(() => undefined);
      }
      return;
    }
    const controller = this.novastarControls.get(address);
    if (!controller) return;
    if (controller.configurationBusy) return;
    this.emit('change', address, { isBusy: true });
    await controller.safeReload(this.serialPorts.get(address)?.nativeUsb);
    if (this.novastarControls.get(address) !== controller) return;
    const novastar = await this.getNovastar(address, first);
    if (this.novastarControls.get(address) !== controller) return;
    if (novastar) this.emit('update', novastar);
    else this.emit('change', address, { isBusy: controller.isBusy });
  }

  async setMapping(address: string, enabled: boolean): Promise<void> {
    if (isTaurusPath(address)) {
      throw new ScreenWriteTargetError(400, 'Mapping недоступен для Taurus');
    }
    const controller = this.novastarControls.get(address);
    if (!controller) throw new ScreenWriteTargetError(404, 'Контроллер не найден');
    if (!controller.session.connection.isConnected) {
      throw new ScreenWriteTargetError(409, 'Контроллер отключён');
    }
    if (controller.configurationBusy)
      throw new ScreenWriteTargetError(409, 'Выполняется настройка контроллера');
    if (controller.mappingRequest) {
      throw new ScreenWriteTargetError(409, 'Предыдущая команда Mapping ещё выполняется');
    }

    const request = Symbol();
    controller.mappingRequest = request;
    try {
      await controller.setMapping(enabled);
      if (
        this.novastarControls.get(address) !== controller ||
        controller.mappingRequest !== request ||
        !controller.session.connection.isConnected
      ) {
        throw new ScreenWriteTargetError(409, 'Соединение с контроллером изменилось');
      }
      controller.mappingEnabled = enabled;
      this.emit('change', address, { mappingEnabled: enabled });
    } finally {
      if (controller.mappingRequest === request) controller.mappingRequest = undefined;
    }
  }

  async withEthernetDiagnostics<T>(
    path: string,
    connectionId: string,
    operation: (
      controller: ScreenConfigurator,
      assertCurrent: () => void,
      progress: (value: ClassicCardProgress) => void,
      topology?: Pick<ClassicTopologyState, 'current' | 'revision'>,
    ) => Promise<T>,
  ): Promise<T> {
    if (!isTaurusPath(path)) return this.withClassicConfiguration(path, connectionId, operation);

    return this.withTaurusSession(
      path,
      connectionId,
      async ({ client, host, assertCurrent, report }) => {
        const configuration = await client.getLedScreenConfiguration();
        assertCurrent();
        const current = summarizeTaurus(configuration);
        const revision = createHash('sha256').update(JSON.stringify(configuration)).digest('hex');
        return withTaurusController(host, client, async controller => {
          assertCurrent();
          return operation(controller, assertCurrent, report, {
            current,
            revision,
          });
        });
      },
    );
  }

  async withTaurusConfiguration<T>(
    path: string,
    connectionId: string,
    operation: (
      layout: TaurusLayout,
      withCards: (
        run: (
          controller: ScreenConfigurator,
          assertCurrent: () => void,
          progress: (value: ClassicCardProgress) => void,
        ) => Promise<T>,
      ) => Promise<T>,
    ) => Promise<T> | T,
  ): Promise<T> {
    return this.withTaurusSession(path, connectionId, async session => {
      const { control, client, host, assertCurrent, report } = session;
      const layout = await readTaurusLayout({
        client,
        assertCurrent,
        getBackup: () => this.getTaurusConfigurationBackup(control),
        setBackup: value => this.setTaurusConfigurationBackup(control, value),
        updateDisplay: ({ screens }) => {
          const width = Math.max(...screens.map(screen => screen.offset.x + screen.size.width));
          const height = Math.max(...screens.map(screen => screen.offset.y + screen.size.height));
          control.info = { ...control.info, width, height };
          this.emit('change', path, { taurus: this.getTaurusState(control), error: undefined });
        },
      });
      return operation(layout, run =>
        withTaurusController(host, client, async controller => {
          assertCurrent();
          return run(controller, assertCurrent, report);
        }),
      );
    });
  }

  async setTaurusMapping(path: string, connectionId: string, enabled: boolean) {
    return this.withTaurusSession(path, connectionId, async session => {
      const { client, host, assertCurrent, control } = session;
      await withTaurusController(host, client, async controller => {
        assertCurrent();
        await controller.setMapping(enabled);
      });
      assertCurrent();
      control.mappingEnabled = enabled;
      this.emit('change', path, { mappingEnabled: enabled });
    });
  }

  private async withTaurusSession<T>(
    path: string,
    connectionId: string,
    operation: (session: {
      control: TaurusControl;
      client: TaurusClient;
      host: string | RndisSession;
      assertCurrent: () => void;
      report: (value: ClassicCardProgress) => void;
    }) => Promise<T>,
  ): Promise<T> {
    requireLicenseCapability('taurus');
    const control = this.taurusControls.get(path);
    if (!control) throw new ScreenWriteTargetError(404, 'Taurus не найден');
    const { client, ethernet } = control;
    if (!client || !ethernet || ethernet.id !== connectionId)
      throw new ScreenWriteTargetError(409, 'Соединение с Taurus изменилось');
    const assertCurrent = () => {
      if (
        this.taurusControls.get(path) !== control ||
        control.client !== client ||
        control.ethernet !== ethernet ||
        control.info.address !== ethernet.host ||
        client.connection.stream.destroyed
      )
        throw new ScreenWriteTargetError(409, 'Соединение с Taurus изменилось');
    };
    assertCurrent();
    assertTaurusIdle(control);
    control.configurationBusy = true;
    this.emit('change', path, { isBusy: true });
    const report = (cardProgress: ClassicCardProgress) => {
      assertCurrent();
      control.cardProgress = cardProgress;
      this.emit('change', path, { cardProgress });
    };
    try {
      const result = await operation({
        control,
        client,
        host: control.rndis ?? ethernet.host,
        assertCurrent,
        report,
      });
      assertCurrent();
      return result;
    } finally {
      control.configurationBusy = false;
      control.cardProgress = undefined;
      if (this.taurusControls.get(path) === control)
        this.emit('change', path, { isBusy: false, cardProgress: null });
    }
  }

  async withClassicConfiguration<T>(
    address: string,
    connectionId: string,
    operation: (
      controller: SafeScreenConfigurator,
      assertCurrent: () => void,
      progress: (value: ClassicCardProgress) => void,
    ) => Promise<T>,
    refreshProperties = false,
  ): Promise<T> {
    const controller = this.novastarControls.get(address);
    if (!controller) throw new ScreenWriteTargetError(404, 'Контроллер не найден');
    const current = () =>
      this.novastarControls.get(address) === controller &&
      controller.configurationId === connectionId &&
      controller.session.connection.isConnected;
    const assertCurrent = () => {
      if (!current()) throw new ScreenWriteTargetError(409, 'Соединение с контроллером изменилось');
    };
    assertCurrent();
    if (
      controller.isBusy ||
      controller.mappingRequest ||
      controller.brightnessReadback?.writing ||
      controller.brightnessReadback?.reading
    ) {
      throw new ScreenWriteTargetError(409, 'Контроллер занят');
    }
    if (refreshProperties) invalidateCalibration(controller);
    controller.configurationBusy = true;
    this.emit('change', address, { isBusy: true });
    let last: ClassicCardProgress | undefined;
    const report = (cardProgress: ClassicCardProgress) => {
      if (
        !current() ||
        (last?.phase === cardProgress.phase &&
          last.card === cardProgress.card &&
          last.percent === cardProgress.percent)
      )
        return;
      last = cardProgress;
      this.emit('change', address, { cardProgress });
    };
    try {
      const result = await operation(controller, assertCurrent, report);
      assertCurrent();
      if (refreshProperties) {
        const device = await this.getNovastar(address);
        if (device && current()) this.emit('update', device);
      }
      return result;
    } finally {
      controller.configurationBusy = false;
      if (this.novastarControls.get(address) === controller) {
        this.emit('change', address, {
          isBusy: controller.isBusy,
          ...(last ? { cardProgress: null } : {}),
        });
      }
    }
  }

  private async writeScreenParameter<K extends ScreenParameter>(
    screenId: ScreenId,
    key: K,
    value: Screen[K],
    write: (
      controller: SafeScreenConfigurator,
      value: NonNullable<Screen[K]>,
      screen: number,
    ) => Promise<boolean | null>,
    read: (controller: SafeScreenConfigurator, screen: number) => Promise<Screen[K]>,
  ) {
    const { path, screen } = screenId;
    const controller = this.novastarControls.get(path);
    if (!controller) throw new ScreenWriteTargetError(404, 'Контроллер не найден');
    if (value === undefined) throw new ScreenWriteTargetError(400, 'Не задано значение');
    if (value !== null) {
      getScreenWriteTarget(controller, screen);
      if (!controller.session.connection.isConnected)
        throw new ScreenWriteTargetError(409, 'Контроллер отключён');
      if (screen !== -1 && !controller.GetScreenAllPort(screen).length)
        throw new ScreenWriteTargetError(409, 'У экрана нет портов');
    }

    const { configurationId, screens } = controller;
    const current = () =>
      this.novastarControls.get(path) === controller &&
      controller.configurationId === configurationId &&
      controller.session.connection.isConnected &&
      controller.screens === screens;
    const targets = screen === -1 ? screens.map((_, index) => index) : [screen];
    const request = Symbol(key);
    for (const index of targets) {
      const info = screens[index];
      if (Number.isSafeInteger(index) && info)
        this.screenWrites.set(info, { ...this.screenWrites.get(info), [key]: request });
    }
    if (value === null) {
      this.emit('screen', screenId, key, value);
      return;
    }

    const latest = (index: number) => this.screenWrites.get(screens[index])?.[key] === request;
    try {
      const result = await write(controller, value, screen);
      if (!current()) throw new ScreenWriteTargetError(409, 'Соединение с контроллером изменилось');
      if (result === null) throw new ScreenWriteTargetError(504, 'Нет ответа контроллера');
      if (result !== true) throw new ScreenWriteTargetError(502, 'Запись не подтверждена');
    } catch (error) {
      // Some ports may already have applied the command. Do not retry the write.
      void series(targets, async index => {
        if (!current() || !latest(index) || controller.configurationBusy) return;
        try {
          const actual = await read(controller, index);
          if (actual != null && current() && latest(index))
            this.emit('screen', { path, screen: index }, key, actual);
        } catch (readError) {
          debug(`Cannot read ${key} for ${path} screen ${index}: ${readError}`);
        }
      });
      throw error;
    }
    if (targets.every(latest)) {
      this.emit('screen', screenId, key, value);
    } else if (screen === -1) {
      for (const index of targets.filter(latest))
        this.emit('screen', { path, screen: index }, key, value);
    }
  }

  setDisplayMode(screenId: ScreenId, value: Screen['mode']) {
    return this.writeScreenParameter(
      screenId,
      'mode',
      value,
      (controller, mode, screen) => controller.WriteDisplayMode(mode, screen),
      (controller, screen) => controller.ReadFirstDisplayMode(screen),
    );
  }

  setGamma(screenId: ScreenId, value: Screen['gamma']) {
    return this.writeScreenParameter(
      screenId,
      'gamma',
      value,
      (controller, gamma, screen) => controller.WriteGamma(gamma, screen),
      (controller, screen) => controller.ReadFirstGamma(screen),
    );
  }

  setRGBVBrightness(screenId: ScreenId, value: Screen['rgbv']) {
    return this.writeScreenParameter(
      screenId,
      'rgbv',
      value,
      (controller, rgbv, screen) => controller.WriteRGBVBrightness(rgbv, screen),
      (controller, screen) => controller.ReadFirstRGBVBrightness(screen),
    );
  }

  async setBrightness(screenId: ScreenId, percent: number, persist = false) {
    const allTaurusEntries = [...this.taurusControls.entries()];
    const matchingSerials = new Set(
      getMatchingTaurusSerials(
        screenId.path,
        allTaurusEntries.map(([, control]) => control.info.sn),
      ),
    );
    const taurusEntries =
      screenId.path === TAURUS_ALL_PATH
        ? allTaurusEntries
        : isTaurusPath(screenId.path)
          ? allTaurusEntries.filter(([, control]) => matchingSerials.has(control.info.sn))
          : allTaurusEntries.filter(
              ([, control]) =>
                !control.rndis && control.info.address === screenId.path.split(':', 1)[0],
            );
    if (isTaurusPath(screenId.path) || taurusEntries.length > 0) {
      requireLicenseCapability('taurus');
      if (screenId.screen !== -1) {
        throw new ScreenWriteTargetError(400, 'Для Taurus допустим только индекс экрана -1');
      }
      if (!taurusEntries.length) throw new ScreenWriteTargetError(404, 'Taurus не найден');
      if (screenId.path !== TAURUS_ALL_PATH && taurusEntries.length > 1) {
        throw new ScreenWriteTargetError(
          409,
          `Неоднозначный серийный номер Taurus ${screenId.path}: ${taurusEntries
            .map(([, control]) => control.info.sn)
            .join(', ')}`,
        );
      }
      // Resolve suffixes against all known players before selecting connected clients.
      const targets = taurusEntries.flatMap(([path, control]) =>
        control.client ? [{ path, control, client: control.client }] : [],
      );
      if (!targets.length) {
        if (screenId.path === TAURUS_ALL_PATH)
          throw new ScreenWriteTargetError(409, 'Нет подключённых Taurus');
        const [, control] = taurusEntries[0];
        if (control.connecting || control.pendingClient)
          throw new ScreenWriteTargetError(409, 'Идёт подключение к Taurus');
        if (this.getTaurusState(control).passwordRequired)
          throw new ScreenWriteTargetError(409, 'Требуется вход в Taurus');
        throw new ScreenWriteTargetError(409, 'Нет соединения с Taurus');
      }
      if (targets.some(({ control }) => control.configurationBusy))
        throw new ScreenWriteTargetError(409, 'Выполняется настройка Taurus');
      await Promise.all(
        targets.map(async target => {
          const { path, control: original, client } = target;
          // IP, serial suffix and wildcard commands can all resolve to this player.
          const current = () => {
            if (this.taurusControls.get(path) !== original || original.client !== client)
              throw new ScreenWriteTargetError(409, 'Соединение с Taurus изменилось');
          };
          const previous = original.brightnessWrite ?? Promise.resolve();
          const write = previous.then(async () => {
            current();
            await client.setBrightness(percent, persist);
            current();
            original.brightness = percent;
            this.emit('change', path, { taurus: this.getTaurusState(original) });
          });
          const tail = write.catch(() => undefined);
          original.brightnessWrite = tail;
          try {
            await write;
          } finally {
            if (original.brightnessWrite === tail) delete original.brightnessWrite;
          }
        }),
      );
      return;
    }
    const controller = this.novastarControls.get(screenId.path);
    if (!controller) {
      if (!this.#unknownPath.has(screenId.path)) {
        debug(`Unknown path: ${screenId.path}`);
        this.#unknownPath.add(screenId.path);
      }
      throw new ScreenWriteTargetError(404, 'Контроллер не найден');
    }
    this.#unknownPath.delete(screenId.path);
    const { path, screen } = screenId;
    const { configurationId } = controller;
    const target = getScreenWriteTarget(controller, screen);
    controller.brightnessReadback ??= { pending: new Set<number>(), reading: false, writing: 0 };
    const state = controller.brightnessReadback;
    clearTimeout(state.timer);
    state.timer = undefined;
    state.writing++;
    try {
      await controller.WriteBrightness(percent, target);
      state.pending.add(screen);
    } catch (error) {
      if (error instanceof TimeoutError)
        throw new ScreenWriteTargetError(504, 'Нет ответа контроллера');
      if (error instanceof ResponseError)
        throw new ScreenWriteTargetError(502, 'Запись яркости не подтверждена');
      throw error;
    } finally {
      state.writing--;
      if (
        !state.writing &&
        state.pending.size &&
        controller.brightnessReadback === state &&
        this.novastarControls.get(path) === controller &&
        controller.configurationId === configurationId
      )
        this.scheduleBrightnessReadback(path, controller, state);
    }
  }

  private scheduleBrightnessReadback(
    path: string,
    controller: SafeScreenConfigurator,
    state: BrightnessReadback,
  ) {
    state.timer = setTimeout(() => {
      state.timer = undefined;
      if (this.novastarControls.get(path) !== controller || controller.brightnessReadback !== state)
        return;
      if (controller.configurationBusy) this.scheduleBrightnessReadback(path, controller, state);
      else void this.readBrightness(path, controller, state);
    }, BRIGHTNESS_READBACK_DELAY_MS);
  }

  private async readBrightness(
    path: string,
    controller: SafeScreenConfigurator,
    state: BrightnessReadback,
  ) {
    if (state.reading) return;
    const current = () =>
      this.novastarControls.get(path) === controller && controller.brightnessReadback === state;
    const pending = (screen: number) => state.pending.has(-1) || state.pending.has(screen);
    state.reading = true;
    try {
      // Another timer can expire while a slow card is still responding.
      while (current() && !state.writing && !state.timer && state.pending.size) {
        const screens = state.pending.has(-1)
          ? controller.screens.map((_, index) => index)
          : [...state.pending];
        state.pending.clear();
        for (const screen of screens) {
          if (!current()) return;
          if (state.writing || state.timer) {
            state.pending.add(screen);
            continue;
          }
          const info = controller.screens[screen];
          if (!info || pending(screen)) continue;
          const rgbvWrite = this.screenWrites.get(info)?.rgbv;
          try {
            const value = await controller.ReadFirstRGBVBrightness(screen);
            if (
              value &&
              current() &&
              !state.writing &&
              controller.screens[screen] === info &&
              !pending(screen) &&
              this.screenWrites.get(info)?.rgbv === rgbvWrite
            )
              this.emit('screen', { path, screen }, 'rgbv', value);
          } catch (error) {
            debug(`Brightness readback failed for ${path} screen ${screen}: ${error}`);
          }
        }
      }
    } finally {
      state.reading = false;
    }
  }

  private getTaurusState(control: TaurusControl): NonNullable<Novastar['taurus']> {
    const { info } = control;
    const hasPassword = Boolean(
      localConfig.get('taurusPasswords')?.[info.sn] ?? process.env.NOVASTAR_TAURUS_PASSWORD,
    );
    return {
      address: info.address,
      port: info.tcpPort,
      aliasName: info.aliasName,
      productName: info.productName,
      serialNumber: info.sn,
      platform: info.platform,
      width: info.width,
      height: info.height,
      authenticated: Boolean(control.client),
      ethernetConnectionId:
        control.client && control.ethernet?.host === info.address
          ? control.ethernet?.id
          : undefined,
      passwordRequired: !control.client && (Boolean(control.loginFailed) || !hasPassword),
      brightness: control.brightness,
      illuminance: control.illuminance,
      displayMode: control.displayMode,
      currentVideoSource: control.currentVideoSource,
      firmwareProgress: control.firmwareProgress,
      ncpProgress: control.ncpProgress,
    };
  }

  private addTaurus(info: TaurusPlayerInfo, rndis?: RndisSession): void {
    if (!hasLicenseCapability('taurus')) return;
    const path = getTaurusPath(info.sn);
    const legacyPath = `${info.address}:5200`;
    if (!rndis && (this.novastarControls.has(legacyPath) || net.sessions[legacyPath])) {
      net.close(legacyPath);
    }
    const current = this.taurusControls.get(path);
    if (current) {
      current.info = info;
      this.emit('change', path, { connected: true, taurus: this.getTaurusState(current) });
      if (!current.client && !current.connecting && !current.loginFailed) {
        void this.connectTaurus(path).catch(() => undefined);
      }
      return;
    }
    const control: TaurusControl = { info, rndis };
    this.taurusControls.set(path, control);
    this.emit('add', {
      path,
      isBusy: false,
      connected: true,
      taurus: this.getTaurusState(control),
    });
    void this.connectTaurus(path).catch(() => undefined);
  }

  private removeTaurus(path: string, control: TaurusControl): void {
    if (this.taurusControls.get(path) !== control) return;
    this.taurusControls.delete(path);
    clearTimeout(control.timeout);
    this.clearTelemetry(path);
    control.pendingClient?.close();
    control.client?.close();
    this.emit('remove', path);
  }

  private handleTaurusDisconnect(
    path: string,
    client: TaurusClient,
    error = 'Taurus connection closed',
  ): void {
    const control = this.taurusControls.get(path);
    if (!control) return;
    if (control.client !== client) return;
    control.client = undefined;
    this.emit('change', path, {
      connected: false,
      error,
      taurus: this.getTaurusState(control),
    });
    clearTimeout(control.timeout);
    if (
      !control.rndis?.closed &&
      !control.loginFailed &&
      this.network &&
      hasLicenseCapability('taurus')
    ) {
      control.timeout = setTimeout(() => {
        void this.connectTaurus(path).catch(() => undefined);
      }, 1000);
      control.timeout.unref();
    }
  }

  private async connectTaurus(path: string, passwordOverride?: string): Promise<void> {
    requireLicenseCapability('taurus');
    const control = this.taurusControls.get(path);
    if (!control) throw new Error(`Unknown Taurus player: ${path}`);
    if (control.connecting) return control.connecting;
    const password =
      passwordOverride ??
      localConfig.get('taurusPasswords')?.[control.info.sn] ??
      process.env.NOVASTAR_TAURUS_PASSWORD;
    if (!password) {
      this.emit('change', path, {
        isBusy: false,
        error: 'Требуется пароль Taurus',
        taurus: this.getTaurusState(control),
      });
      return;
    }

    const connecting = (async () => {
      this.emit('change', path, { isBusy: true, error: undefined });
      control.client?.close();
      control.client = undefined;
      let client: TaurusClient | undefined;
      try {
        const host = control.info.address;
        client = control.rndis
          ? await control.rndis.connect()
          : await TaurusClient.connect({
              host,
              port: control.info.tcpPort,
              privacy: control.info.privacy,
            });
        if (this.taurusControls.get(path) !== control) {
          client.close();
          throw new Error('Соединение с Taurus изменилось');
        }
        control.pendingClient = client;
        const result = await client.login({ sn: control.info.sn, password });
        if (this.taurusControls.get(path) !== control)
          throw new Error('Соединение с Taurus изменилось');
        if (!result.logined) throw new Error('Taurus login was rejected');
        control.pendingClient = undefined;
        const connectedClient = client;
        control.client = connectedClient;
        control.ethernet = { id: randomUUID(), host };
        control.mappingEnabled = null;
        connectedClient.connection.stream.once('close', () => {
          this.handleTaurusDisconnect(path, connectedClient);
        });
        control.loginFailed = false;
        if (passwordOverride) {
          localConfig.set('taurusPasswords', {
            ...localConfig.get('taurusPasswords'),
            [control.info.sn]: passwordOverride,
          });
        }
        this.emit('change', path, {
          connected: true,
          isBusy: false,
          mappingEnabled: null,
          error: undefined,
          taurus: this.getTaurusState(control),
        });
        await this.updateTaurusState(path);
      } catch (error) {
        control.pendingClient = undefined;
        if (this.taurusControls.get(path) !== control) throw error;
        client?.close();
        control.loginFailed = error instanceof TaurusResponseError;
        this.emit('change', path, {
          connected: control.loginFailed,
          isBusy: false,
          error: (error as Error).message,
          taurus: this.getTaurusState(control),
        });
        throw error;
      }
    })();
    control.connecting = connecting;
    try {
      await connecting;
    } finally {
      control.connecting = undefined;
    }
  }

  private async updateTaurusState(path: string): Promise<void> {
    if (!hasLicenseCapability('taurus')) return;
    const control = this.taurusControls.get(path);
    if (!control?.client) return;
    const { client } = control;
    clearTimeout(control.timeout);
    const [brightness, illuminance, videoConfiguration, currentVideoSource] =
      await Promise.allSettled([
        client.getBrightness(),
        client.getEnvironmentBrightness(),
        client.getVideoConfiguration(),
        client.getCurrentVideoSource(),
      ]);
    if (this.taurusControls.get(path) !== control || control.client !== client) return;
    if (brightness.status === 'rejected' && illuminance.status === 'rejected') {
      client.close();
      this.handleTaurusDisconnect(
        path,
        client,
        brightness.reason instanceof Error ? brightness.reason.message : String(brightness.reason),
      );
      return;
    }
    if (brightness.status === 'fulfilled') control.brightness = brightness.value.ratio;
    if (illuminance.status === 'fulfilled') {
      control.illuminance = illuminance.value;
      this.emit('illuminance', path, illuminance.value);
    }
    if (videoConfiguration.status === 'fulfilled') {
      const { mode, source } = videoConfiguration.value;
      control.displayMode =
        mode === TaurusVideoMode.Scheduled
          ? 'scheduled'
          : mode === TaurusVideoMode.HdmiPreferred
            ? 'hdmiPreferred'
            : source === TaurusVideoSource.Hdmi
              ? 'hdmi'
              : 'internal';
    }
    if (currentVideoSource.status === 'fulfilled') {
      control.currentVideoSource =
        currentVideoSource.value === TaurusVideoSource.Hdmi ? 'hdmi' : 'internal';
    }
    const taurus = this.getTaurusState(control);
    this.emit('change', path, { connected: true, error: undefined, taurus });
    control.timeout = setTimeout(
      () => void this.updateTaurusState(path),
      TAURUS_HEARTBEAT_INTERVAL_MS,
    );
    control.timeout.unref();
  }

  async loginTaurus(path: string, password: string): Promise<void> {
    requireLicenseCapability('taurus');
    if (!password) throw new Error('Taurus password is empty');
    const control = this.taurusControls.get(path);
    if (!control) throw new Error(`Unknown Taurus player: ${path}`);
    control.loginFailed = false;
    await this.connectTaurus(path, password);
  }

  async setTaurusDisplayMode(path: string, mode: TaurusDisplayMode): Promise<void> {
    const { control, client } = await this.getTaurusClient(path);
    if (mode === 'internal') await client.setAsynchronousMode();
    else if (mode === 'hdmi') await client.setSynchronousMode();
    else if (mode === 'hdmiPreferred') {
      await client.setSynchronousMode({ fallbackToInternal: true });
    } else if (mode === 'scheduled') {
      await client.setVideoConfiguration({ mode: TaurusVideoMode.Scheduled });
    } else {
      throw new RangeError(`Unknown Taurus display mode: ${String(mode)}`);
    }
    const [configuration, source] = await Promise.all([
      client.getVideoConfiguration(),
      client.getCurrentVideoSource(),
    ]);
    control.displayMode =
      configuration.mode === TaurusVideoMode.Scheduled
        ? 'scheduled'
        : configuration.mode === TaurusVideoMode.HdmiPreferred
          ? 'hdmiPreferred'
          : configuration.source === TaurusVideoSource.Hdmi
            ? 'hdmi'
            : 'internal';
    control.currentVideoSource = source === TaurusVideoSource.Hdmi ? 'hdmi' : 'internal';
    this.emit('change', path, { taurus: this.getTaurusState(control) });
  }

  private async getTaurusClient(
    path: string,
  ): Promise<{ control: TaurusControl; client: TaurusClient }> {
    requireLicenseCapability('taurus');
    const control = this.taurusControls.get(path);
    if (!control) throw new Error(`Unknown Taurus player: ${path}`);
    if (!control.client && !control.loginFailed) {
      if (control.connecting) await control.connecting;
      else await this.connectTaurus(path);
    }
    if (this.taurusControls.get(path) !== control)
      throw new Error('Соединение с Taurus изменилось');
    if (!control.client) throw new Error('Taurus authentication is required');
    return { control, client: control.client };
  }

  private getTaurusConfigurationBackup(
    control: TaurusControl,
  ): TaurusLedScreenConfiguration | undefined {
    return localConfig.get('taurusConfigurationBackups')?.[control.info.sn];
  }

  private setTaurusConfigurationBackup(
    control: TaurusControl,
    configuration: TaurusLedScreenConfiguration | undefined,
  ): void {
    const backups = localConfig.get('taurusConfigurationBackups') ?? {};
    if (configuration) {
      localConfig.set('taurusConfigurationBackups', {
        ...backups,
        [control.info.sn]: configuration,
      });
      return;
    }
    const { [control.info.sn]: _removed, ...remaining } = backups;
    localConfig.set('taurusConfigurationBackups', remaining);
  }

  async getTaurusScreenConfiguration(path: string) {
    const { control, client } = await this.getTaurusClient(path);
    return {
      current: await client.getLedScreenConfiguration(),
      backupAvailable: Boolean(this.getTaurusConfigurationBackup(control)),
    };
  }

  // Clients before 5.8.1 can still inspect modules, but their combined load/save
  // request must never silently persist the preview.
  async inspectTaurusCalibration(path: string, requestedTargets: TaurusCalibrationTarget[]) {
    const { control, client } = await this.getTaurusClient(path);
    // This older API opens an OS socket internally, outside the USB network.
    if (control.rndis) throw new Error('Для этой проверки подключите Taurus по Ethernet');
    assertTaurusIdle(control);
    control.configurationBusy = true;
    this.emit('change', path, { isBusy: true });
    try {
      return await client.inspectReceivingCardCalibration(requestedTargets);
    } finally {
      control.configurationBusy = false;
      this.emit('change', path, { isBusy: false });
    }
  }

  async inspectTaurusScreenConfiguration(path: string, filename: string) {
    const state = await this.getTaurusScreenConfiguration(path);
    return inspectTaurusScr(filename, state.current, state.backupAvailable);
  }

  async inspectTaurusNcpConfiguration(path: string, filename: string) {
    const { control, client } = await this.getTaurusClient(path);
    const inspection = await inspectTaurusNcp(filename, await client.getLedScreenConfiguration());
    const versions = new Map(
      (
        await client.getReceivingCardVersions(
          inspection.targets.map(({ port, receivingCard }) => ({ port, receivingCard })),
        )
      ).map(version => [`${version.port}:${version.receivingCard}`, version]),
    );
    return {
      ...inspection,
      // Hide the firmware action for the USB path, which has no FTP transport.
      cabinets: control.rndis
        ? inspection.cabinets.map(cabinet => ({ ...cabinet, firmware: undefined }))
        : inspection.cabinets,
      targets: inspection.targets.map(target => ({
        ...target,
        version: versions.get(`${target.port}:${target.receivingCard}`),
      })),
    };
  }

  async applyTaurusScreenConfiguration(path: string, filename: string) {
    const { control, client } = await this.getTaurusClient(path);
    assertTaurusIdle(control);
    invalidateCalibration(client);
    control.configurationBusy = true;
    try {
      const current = await client.getLedScreenConfiguration();
      const inspection = inspectTaurusScr(
        filename,
        current,
        Boolean(this.getTaurusConfigurationBackup(control)),
      );
      if (!this.getTaurusConfigurationBackup(control)) {
        this.setTaurusConfigurationBackup(control, current);
      }
      this.emit('change', path, { isBusy: true, error: undefined });
      const actual = await writeAndVerifyTaurusConfiguration(client, inspection.target);
      const width = Math.max(...actual.screens.map(screen => screen.offset.x + screen.size.width));
      const height = Math.max(
        ...actual.screens.map(screen => screen.offset.y + screen.size.height),
      );
      control.info = { ...control.info, width, height };
      const result = {
        current: actual,
        backupAvailable: true,
      };
      this.emit('change', path, {
        connected: true,
        isBusy: false,
        error: undefined,
        taurus: this.getTaurusState(control),
      });
      return result;
    } catch (error) {
      this.emit('change', path, {
        isBusy: false,
        error: (error as Error).message,
        taurus: this.getTaurusState(control),
      });
      throw error;
    } finally {
      control.configurationBusy = false;
    }
  }

  async restoreTaurusScreenConfiguration(path: string) {
    const { control, client } = await this.getTaurusClient(path);
    assertTaurusIdle(control);
    const backup = this.getTaurusConfigurationBackup(control);
    if (!backup) throw new Error('No Taurus screen configuration backup is available');
    invalidateCalibration(client);
    control.configurationBusy = true;
    this.emit('change', path, { isBusy: true, error: undefined });
    try {
      const actual = await writeAndVerifyTaurusConfiguration(client, backup);
      this.setTaurusConfigurationBackup(control, undefined);
      const width = Math.max(...actual.screens.map(screen => screen.offset.x + screen.size.width));
      const height = Math.max(
        ...actual.screens.map(screen => screen.offset.y + screen.size.height),
      );
      control.info = { ...control.info, width, height };
      const result = { current: actual, backupAvailable: false };
      this.emit('change', path, {
        connected: true,
        isBusy: false,
        error: undefined,
        taurus: this.getTaurusState(control),
      });
      return result;
    } catch (error) {
      this.emit('change', path, {
        isBusy: false,
        error: (error as Error).message,
        taurus: this.getTaurusState(control),
      });
      throw error;
    } finally {
      control.configurationBusy = false;
    }
  }

  async applyTaurusNcpConfiguration(
    path: string,
    filename: string,
    cabinetIndex: number,
    requestedTargets: Array<{ port: number; receivingCard: number }>,
    dataGroupOrder?: readonly number[],
  ) {
    const { control, client } = await this.getTaurusClient(path);
    assertTaurusIdle(control);
    if (!Number.isInteger(cabinetIndex) || cabinetIndex < 0) {
      throw new RangeError('Invalid NCP cabinet index');
    }
    validateTaurusNcpFilename(filename);
    if (!requestedTargets.length) throw new RangeError('Select at least one receiving card');
    invalidateCalibration(client);
    control.configurationBusy = true;
    control.ncpProgress = undefined;
    this.emit('change', path, { isBusy: true, error: undefined });
    try {
      const topology = await client.getLedScreenConfiguration();
      const availableTargetList = getTaurusNcpTargets(topology);
      const availableTargets = new Set(
        availableTargetList.map(target => `${target.port}:${target.receivingCard}`),
      );
      const uniqueTargets = [
        ...new Map(
          requestedTargets.map(target => [`${target.port}:${target.receivingCard}`, target]),
        ).values(),
      ];
      uniqueTargets.forEach(target => {
        if (!availableTargets.has(`${target.port}:${target.receivingCard}`)) {
          throw new RangeError(
            `Receiving card ${target.receivingCard + 1} on port ${target.port + 1} is not configured`,
          );
        }
      });
      const decoded = await loadNcpConfig(filename);
      const sourceCabinet = decoded.cabinets[cabinetIndex];
      if (!sourceCabinet) throw new RangeError('NCP cabinet was not found');
      const cabinet = dataGroupOrder
        ? reorderNcpDataGroupBlocks(sourceCabinet, dataGroupOrder)
        : sourceCabinet;
      const updateProgress = (progress: TaurusNcpProgress): void => {
        control.ncpProgress = progress;
        this.emit('change', path, { taurus: this.getTaurusState(control) });
      };
      const allReceivingCards = uniqueTargets.length === availableTargetList.length;
      const sendTargets = allReceivingCards ? [availableTargetList[0]] : uniqueTargets;
      if (!sendTargets[0]) throw new RangeError('No receiving cards are configured');
      const bytesPerTarget = cabinet.parameters.reduce(
        (sum, parameter) => sum + parameter.data.length,
        0,
      );
      const total = sendTargets.length * bytesPerTarget;
      updateProgress({ stage: 'applying', completed: 0, total });
      const host = control.rndis ?? control.info.address;
      await withTaurusController(host, client, async ({ session }) => {
        for (let targetIndex = 0; targetIndex < sendTargets.length; targetIndex += 1) {
          const target = sendTargets[targetIndex];
          await sendNcpCabinetConfig(
            session,
            cabinet,
            { sender: 0, port: target.port, receivingCard: target.receivingCard },
            {
              allReceivingCards,
              readinessTargets: allReceivingCards
                ? availableTargetList.map(item => ({
                    sender: 0,
                    port: item.port,
                    receivingCard: item.receivingCard,
                  }))
                : undefined,
              onProgress: progress => {
                const completed = targetIndex * bytesPerTarget + progress.completedBytes;
                updateProgress({
                  stage: 'applying',
                  completed,
                  total,
                  progress: total > 0 ? (completed / total) * 100 : undefined,
                  port: allReceivingCards ? undefined : target.port,
                  receivingCard: allReceivingCards ? undefined : target.receivingCard,
                });
              },
            },
          );
        }
      });
      this.emit('change', path, {
        connected: true,
        isBusy: false,
        error: undefined,
        taurus: this.getTaurusState(control),
      });
      return { completed: uniqueTargets.length, total: uniqueTargets.length, progress: 100 };
    } catch (error) {
      this.emit('change', path, {
        isBusy: false,
        error: (error as Error).message,
        taurus: this.getTaurusState(control),
      });
      throw error;
    } finally {
      control.ncpProgress = undefined;
      control.configurationBusy = false;
      this.emit('change', path, { taurus: this.getTaurusState(control) });
    }
  }

  async applyTaurusFirmware(
    path: string,
    filename: string,
    cabinetIndex: number,
    requestedTargets: Array<Pick<TaurusNcpTarget, 'port' | 'receivingCard'>>,
  ): Promise<TaurusFirmwareApplyResult> {
    const { control, client } = await this.getTaurusClient(path);
    // FTP opens a second connection to a dynamic port outside the isolated stack.
    if (control.rndis) throw new Error('Для прошивки подключите Taurus по Ethernet');
    assertTaurusIdle(control);
    if (!Number.isInteger(cabinetIndex) || cabinetIndex < 0) {
      throw new RangeError('Invalid NCP cabinet index');
    }
    validateTaurusNcpFilename(filename);
    if (!requestedTargets.length) throw new RangeError('Select at least one receiving card');
    invalidateCalibration(client);
    control.configurationBusy = true;
    this.emit('change', path, { isBusy: true, error: undefined });
    try {
      const topology = await client.getLedScreenConfiguration();
      const availableTargets = new Set(
        getTaurusNcpTargets(topology).map(target => `${target.port}:${target.receivingCard}`),
      );
      const uniqueTargets = [
        ...new Map(
          requestedTargets.map(target => [`${target.port}:${target.receivingCard}`, target]),
        ).values(),
      ];
      uniqueTargets.forEach(target => {
        if (!availableTargets.has(`${target.port}:${target.receivingCard}`)) {
          throw new RangeError(
            `Receiving card ${target.receivingCard + 1} on port ${target.port + 1} is not configured`,
          );
        }
      });

      const firmware = await loadTaurusNcpFirmware(filename, cabinetIndex);
      if (pathModule.extname(firmware.info.filename).toLowerCase() !== '.zip') {
        throw new TypeError('Receiving-card firmware must be a ZIP archive');
      }
      const before = await client.getReceivingCardVersions(uniqueTargets);
      before.forEach(target => {
        const label = `Receiving card ${target.receivingCard + 1} on port ${target.port + 1}`;
        if (target.error || target.modelId === undefined) {
          throw new Error(`${label} did not return its model information`);
        }
        if (target.modelId !== firmware.info.modelId) {
          throw new RangeError(
            `${label} has model ${formatReceivingCardModel(target.modelId)} (ID ${target.modelId}), firmware requires ${formatNcpCardModel(firmware.info.modelId, firmware.info.model)} (ID ${firmware.info.modelId})`,
          );
        }
      });

      const md5 = createHash('md5').update(firmware.data).digest('hex');
      const safeName =
        pathModule
          .basename(firmware.info.filename, pathModule.extname(firmware.info.filename))
          .replace(/[^a-z\d._-]+/gi, '-')
          .replace(/^-+|-+$/g, '') || 'receiving-card-firmware';
      const ftpPath = `/sdcard/gmib/${safeName}-${md5.slice(0, 12)}.zip`;
      const devicePath = `/mnt${ftpPath}`;
      await uploadTaurusFile({
        host: control.info.address,
        port: control.info.ftpPort ?? TAURUS_FTP_PORT,
        password: await client.getFtpPassword(),
        remotePath: ftpPath,
        data: firmware.data,
      });
      await client.applyReceivingCardFirmware(devicePath, uniqueTargets, {
        onProgress: progress => {
          control.firmwareProgress = progress;
          this.emit('change', path, { taurus: this.getTaurusState(control) });
        },
      });
      await delay(2);
      const versions = await client.getReceivingCardVersions(uniqueTargets);
      control.firmwareProgress = undefined;
      this.emit('change', path, {
        connected: true,
        isBusy: false,
        error: undefined,
        taurus: this.getTaurusState(control),
      });
      return { completed: uniqueTargets.length, total: uniqueTargets.length, versions };
    } catch (error) {
      control.firmwareProgress = undefined;
      this.emit('change', path, {
        isBusy: false,
        error: (error as Error).message,
        taurus: this.getTaurusState(control),
      });
      throw error;
    } finally {
      control.configurationBusy = false;
    }
  }

  openBroadcastDetector() {
    const { network } = this;
    void this.closeBroadcastDetector().then(() => {
      if (!network || this.network !== network) return;
      const broadcastDetector = dgram.createSocket('udp4');
      broadcastDetector.bind(UDP_PORT, () => {
        // debug(`listen on ${UDP_PORT}`);
        broadcastDetector.setBroadcast(true);
        broadcastDetector.setMulticastTTL(128);
        try {
          broadcastDetector.addMembership(MULTICAST_ADDRESS);
        } catch (e) {
          debug(`error while addMembership: ${(e as Error).message}`);
        }
      });
      broadcastDetector.on('message', (msg, remote) => {
        // debug(`MULTICAST: ${msg}, ${JSON.stringify(remote)}`);
        if (this.broadcastDetector !== broadcastDetector) return;
        if (msg.toString().startsWith(REQ)) this.emitBroadcastDetected(remote.address);
      });
      broadcastDetector.once('error', err => debug(`error while detector: ${err.message}`));
      this.broadcastDetector = broadcastDetector;
    });
  }

  closeBroadcastDetector(): Promise<void> {
    return new Promise<void>(resolve => {
      const { broadcastDetector } = this;
      if (!broadcastDetector) {
        resolve();
      } else {
        this.broadcastDetector = undefined;
        this.externalBroadcastDetection.clearPending();
        broadcastDetector.close(() => {
          setTimeout(() => broadcastDetector.removeAllListeners(), 0);
          resolve();
        });
      }
    });
  }

  private async discoverRndis(allowed: boolean) {
    const network = this.network;
    if (!network) return undefined;
    const serial = network.usbSerial;
    if (!serial) return undefined;
    if (!allowed) {
      network.usbAbort?.abort();
      return undefined;
    }
    if (network.rndis && !network.rndis.closed) return network.rndis;
    const abort = new AbortController();
    network.usbAbort = abort;
    try {
      const { openRndisSession } = await import('./taurusRndis/session');
      const session = await openRndisSession(serial, abort.signal);
      if (network !== this.network || !hasLicenseCapability('taurus') || session.closed) {
        await session.close();
        return undefined;
      }
      network.rndis = session;
      session.signal.addEventListener(
        'abort',
        () => {
          if (network.rndis !== session) return;
          network.rndis = undefined;
          const path = getTaurusPath(serial);
          const control = this.taurusControls.get(path);
          if (control?.rndis === session) this.removeTaurus(path, control);
        },
        { once: true },
      );
      return session;
    } catch (error) {
      debug(`Taurus USB discovery failed: ${(error as Error).message}`);
      return undefined;
    }
  }

  private async findDevices(network: Network): Promise<void> {
    const { dest } = network;
    await this.closeBroadcastDetector();
    if (this.network !== network) return;
    const screens = await getScreens();
    if (this.network !== network) return;
    const hardAddresses = flatten(
      await asyncSerial(screens, screen => getAddressesForScreen(screen.id)),
    ).filter(address => reIPv4.test(address));
    if (this.network !== network) return;
    hardAddresses.forEach(address => {
      if (!this.hasNetDevice(address)) net.open(address);
    });
    const taurusAllowed = hasLicenseCapability('taurus');
    const [addresses, taurusPlayers, rndis] = await Promise.all([
      findNetDevices(dest),
      discoverLicensedTaurus(taurusAllowed, dest, discoverTaurusPlayers),
      this.discoverRndis(taurusAllowed),
    ]);
    if (this.network !== network) return;
    this.openBroadcastDetector();
    const taurusAddresses = new Set(taurusPlayers.map(player => player.address));
    addresses.forEach(address => {
      if (taurusAddresses.has(address)) return;
      if (!this.hasNetDevice(address) && !hardAddresses.includes(address)) {
        net.open(address);
      }
    });
    // The selected serial is USB-only. Its private IP may overlap another LAN device.
    const discoveredTaurus = new Set<string>();
    for (const player of taurusPlayers) {
      if (player.sn === network.usbSerial) continue;
      this.addTaurus(player);
      discoveredTaurus.add(getTaurusPath(player.sn));
    }
    if (rndis && !rndis.closed) {
      this.addTaurus(rndis.info, rndis);
      discoveredTaurus.add(getTaurusPath(rndis.info.sn));
    }
    this.taurusControls.forEach((control, path) => {
      if (!discoveredTaurus.has(path) && !control.client && !control.connecting) {
        this.removeTaurus(path, control);
      }
    });
  }

  async discover(): Promise<void> {
    await Promise.all([this.discoverNetwork(), this.discoverSerial(false)]);
  }

  async discoverSerial(localOnly = true): Promise<void> {
    if (this.stopUsbWatch) await this.findNativeUsb(this.stopUsbWatch);
    const pending = [...this.serialPorts.keys()].filter(
      id => (!localOnly || id.startsWith('/')) && !this.novastarControls.has(id),
    );
    await Promise.all(pending.map(id => this.checkSerial(id)));
  }

  /** USB stays attached when another GMIB takes over LAN discovery. */
  startNativeUsb(): void {
    if (this.stopUsbWatch) return;
    const refresh = () => {
      void this.discoverSerial().catch(error => debug('Native USB discovery failed: %s', error));
    };
    this.stopUsbWatch = watchUsbDevices(() => {
      clearTimeout(this.usbTimer);
      // NiBUS reads USB string descriptors two seconds after hot-plug.
      this.usbTimer = setTimeout(refresh, 2500).unref();
    });
    refresh();
  }

  private async findNativeUsb(watch: () => void): Promise<void> {
    const devices = findUsbDevices();
    const present = new Set(devices.map(({ path }) => '/' + path));
    this.serialPorts.forEach((port, id) => {
      if (port.nativeUsb && !present.has(id)) this.closeSerialPort(id, port);
    });
    await Promise.all(
      devices.map(async ({ path }) => {
        const id = '/' + path;
        if (this.serialPorts.has(id)) return;
        try {
          const { connection } = await usb.open(path, {
            readOnly: process.env.GMIB_NOVASTAR_USB === 'read-only',
          });
          if (this.stopUsbWatch !== watch) {
            if (!this.stopUsbWatch) connection.close();
            return;
          }
          if (!connection.isConnected || this.serialPorts.has(id)) return;
          const port: SerialPort = { socket: connection.stream, connection, nativeUsb: true };
          this.serialPorts.set(id, port);
          connection.once('close', () => this.closeSerialPort(id, port));
        } catch (error) {
          debug('Cannot open %s: %s', path, error);
        }
      }),
    );
  }

  private async discoverNetwork(): Promise<void> {
    const { network } = this;
    if (!network) return;
    clearTimeout(this.finder);
    if (this.discovery) return this.discovery;
    const discovery = this.findDevices(network);
    this.discovery = discovery;
    try {
      await discovery;
    } finally {
      if (this.discovery === discovery) this.discovery = undefined;
      if (this.network === network) {
        this.finder = setTimeout(
          () =>
            void this.discoverNetwork().catch(error =>
              debug(`NovaStar discovery failed: ${(error as Error).message}`),
            ),
          network.interval ?? 30000,
        );
      }
    }
  }

  open({ dest, interval = 30000 }: Options = {}): boolean {
    if (this.network) return false;
    // A discovery from a previous master term may finish after we reopen.
    this.network = { dest, interval, usbSerial: macTaurusSerial() };

    net.on('open', this.openHandler);
    net.on('disconnect', this.disconnectHandler);
    net.on('close', this.closeHandler);

    void this.discoverNetwork().catch(error =>
      debug(`Initial NovaStar discovery failed: ${(error as Error).message}`),
    );
    this.emit('open');

    return true;
  }

  async close(): Promise<boolean> {
    clearTimeout(this.usbTimer);
    this.stopUsbWatch?.();
    this.stopUsbWatch = undefined;
    this.serialPorts.forEach((port, id) => this.closeSerialPort(id, port));
    const [closed] = await Promise.all([this.closeNetwork(), usb.release()]);
    return closed;
  }

  /** Yield network discovery and legacy forwarded ports, keeping local USB bridges alive. */
  async closeNetwork(): Promise<boolean> {
    this.serialPorts.forEach((port, id) => {
      if (!id.startsWith('/')) this.closeSerialPort(id, port);
    });
    if (!this.network) return false;
    const { usbAbort, rndis } = this.network;
    this.network = undefined;
    usbAbort?.abort();
    this.discovery = undefined;
    clearTimeout(this.finder);
    net.off('open', this.openHandler);
    net.off('disconnect', this.disconnectHandler);
    net.off('close', this.closeHandler);
    this.novastarControls.forEach((controller, address) => {
      if (controller.isSerial) return;
      this.removeController(address);
      controller.session.close();
    });
    Object.entries(net.sessions).forEach(([address, session]) => {
      // @novastar/net 3.0.0 may retry a destroyed socket after a disconnect.
      if (session.connection.stream?.destroyed) {
        session.connection.once('open', () => {
          if (!this.network && net.sessions[address] === session) net.close(address);
        });
      }
      net.close(address);
    });
    this.taurusControls.forEach((control, path) => this.removeTaurus(path, control));
    this.externalBroadcastDetection.reset();
    await Promise.all([this.closeBroadcastDetector(), rndis?.close()]);
    await delay(0);
    if (!this.network) this.emit('close');
    return true;
  }

  /** Read the existing discovery cache without opening control connections. */
  getDiscoveredTaurusSerials = (): string[] =>
    [...this.taurusControls.values()].map(control => control.info.sn);

  getTaurusUsbConnections(
    adapters: readonly { serialNumber: string; interfaceAlias: string }[],
    interfaces = networkInterfaces(),
  ) {
    return [...this.taurusControls.values()].flatMap(({ info, rndis, client }) => {
      const { sn: serialNumber, address } = info;
      if (rndis && !rndis.closed) return [{ serialNumber, address }];
      // A USB cable can be attached while this same player is controlled over LAN.
      const socket = client?.connection.stream;
      if (!(socket instanceof TcpSocket) || !socket.localAddress || socket.destroyed) return [];
      const usb = adapters.some(
        adapter =>
          adapter.serialNumber.toUpperCase() === serialNumber.toUpperCase() &&
          interfaces[adapter.interfaceAlias]?.some(local => local.address === socket.localAddress),
      );
      return usb ? [{ serialNumber, address }] : [];
    });
  }

  private async getControllers(localOnly: boolean): Promise<Novastar[]> {
    const entries = [...this.novastarControls.entries()].filter(
      ([path, controller]) => !localOnly || (controller.isSerial && path.startsWith('/')),
    );
    const controllers = await Promise.all(
      entries.map(async ([address, controller]) => {
        const novastar = await this.getNovastar(address, true);
        if (this.novastarControls.get(address) !== controller) return undefined;
        return (
          novastar ?? {
            path: address,
            isBusy: controller.isBusy,
            connected: controller.session.connection.isConnected,
            mappingEnabled: controller.mappingEnabled,
            configurationId: controller.configurationId,
            isSerial: controller.isSerial,
            ...(supportsScreenCheck(controller, address) && { screenCheckAvailable: true }),
          }
        );
      }),
    );
    return controllers.filter(notEmpty);
  }

  getLocalSerials = (): Promise<Novastar[]> => this.getControllers(true);

  getAll = async (): Promise<Novastar[]> => {
    debug(`getAll: ${[...this.novastarControls.keys(), ...this.taurusControls.keys()].join(', ')}`);
    const controllers = await this.getControllers(false);
    return [
      ...controllers,
      ...[...this.taurusControls.entries()].map(([path, control]) => ({
        path,
        isBusy: Boolean(control.connecting || control.configurationBusy || control.telemetryBusy),
        cardProgress: control.cardProgress,
        mappingEnabled: control.mappingEnabled,
        connected: true,
        taurus: this.getTaurusState(control),
      })),
    ];
  };

  private async probeSerial(id: string, connection: Connection<Duplex>): Promise<void> {
    const controller = new SafeScreenConfigurator(connection);
    controller.isSerial = true;
    // A reply without DVI input is valid. Only enumerate the screen once the sender responds.
    const signal = await controller.ReadHasDVISignalIn();
    if (
      signal == null ||
      !connection.isConnected ||
      this.serialPorts.get(id)?.connection !== connection
    )
      return;
    this.novastarControls.set(id, controller);
    this.emit('add', {
      path: id,
      isSerial: true,
      isBusy: true,
      connected: true,
      hasDVISignalIn: signal,
      mappingEnabled: controller.mappingEnabled,
      configurationId: controller.configurationId,
    });
    await this.reload(id, true);
  }

  private checkSerial(id: string): Promise<void> {
    const port = this.serialPorts.get(id);
    if (!port?.connection?.isConnected) return Promise.resolve();
    if (port.checking) return port.checking;
    clearTimeout(port.timer);
    const check = this.novastarControls.has(id)
      ? this.updateState(id)
      : this.probeSerial(id, port.connection);
    port.checking = check
      .catch(error => debug(`Serial check failed for ${id}: ${error}`))
      .finally(() => {
        port.checking = undefined;
        if (this.serialPorts.get(id) === port && port.connection?.isConnected) {
          port.timer = setTimeout(() => void this.checkSerial(id), 30000).unref();
        }
      });
    return port.checking;
  }

  private closeSerialPort(id: string, port: SerialPort): void {
    if (this.serialPorts.get(id) !== port) return;
    clearTimeout(port.timer);
    this.serialPorts.delete(id);
    this.removeController(id);
    if (port.connection?.isConnected) port.connection.close();
    port.socket.destroy();
  }

  createSerialConnection(path: string, port: number, host = ''): Promise<void> {
    const id = `${isLocalhost(host) ? '' : host}${path.startsWith('/') ? '' : '/'}${path}`;
    if (this.serialPorts.has(id)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const socket = connect(port, host);
      const serial: SerialPort = { socket };
      this.serialPorts.set(id, serial);
      socket.once('error', reject);
      socket.once('close', () => {
        if (serial.connection) {
          serial.connection.close();
        } else {
          if (this.serialPorts.get(id) === serial) this.serialPorts.delete(id);
          reject(new Error(`Serial port closed: ${id}`));
        }
      });
      socket.once('connect', () => {
        if (this.serialPorts.get(id) !== serial) return;
        socket.write(path);
        const connection = new Connection(socket, { serial: true });
        serial.connection = connection;
        connection.once('close', () => this.closeSerialPort(id, serial));
        serial.timer = setTimeout(() => void this.checkSerial(id), 1000).unref();
        resolve();
      });
    });
  }
}

export default new MasterBrowser();
