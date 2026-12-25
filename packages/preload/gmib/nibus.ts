import { ipcRenderer } from 'electron';
import type { Socket } from 'node:net';
import type {
  Address,
  DeviceId,
  Display,
  FoundListener,
  Host,
  IDevice,
  INibusConnection,
  Kind,
  NibusSessionEvents,
  PortArg,
} from '@nibus/core';
import type { VersionInfo } from '@nibus/core/nibus/NibusConnection';
import { findDeviceById, findMibByType, Flasher, getNibusSession } from '@nibus/core';
import { nanoid } from 'nanoid';
import debugFactory from 'debug';
import debounce from 'lodash/debounce';
import memoize from 'lodash/memoize';
import sortBy from 'lodash/sortBy';
import { updateConfig } from '/@renderer/store/configSlice';
import { setCurrentHealth } from '/@renderer/store/currentSlice';
import { addLog } from '/@renderer/store/logSlice';
import type { DeviceProps, DeviceState } from '/@renderer/store/devicesSlice';
import {
  addDevice,
  changeAddress,
  connectionClosed,
  deviceBusy,
  deviceReady,
  removeDevice,
  setConnected,
  setDeviceError,
  setParent,
  updateProperty,
  updateProps,
} from '/@renderer/store/devicesSlice';
import type { MibInfo, PropMetaInfo } from '/@renderer/store/mibsSlice';
import { addMib } from '/@renderer/store/mibsSlice';
import { addRemoteHost, getRemoteId, removeRemoteHost } from '/@renderer/store/remoteHostsSlice';
import { ILLUMINATION, pushSensorValue, TEMPERATURE } from '/@renderer/store/sensorsSlice';
import {
  addDetected,
  releaseSession,
  resetDetected,
  setDisplays,
  setHostDescription,
  setOnline,
  setPortCount,
  setSearching,
  setStatus,
} from '/@renderer/store/sessionSlice';
import type { Config } from '/@common/config';
import { configForHost } from '/@common/config';
import type {
  Health,
  Modules,
  NibusTelemetry,
  RemoteHost,
  SensorsData,
  ValueState,
  ValueType,
} from '/@common/helpers';
import { getModuleTemperature, supportsMinihostTelemetry, toErrorMessage } from '/@common/helpers';
import { supportsFeature } from '/@common/capabilities';
import { host, isRemoteSession, port, version as remoteVersion } from '/@common/remote';

import { getSecret, initialized } from '../common/identify';
import log from '../common/initlog';

import { inspectCharonFirmware as inspectFirmware, updateCharon } from './charonFirmware';
import { createDeviceWriter } from './deviceWriter';
import { getMibKey, initializeExternalMibs } from './externalMibs';
import Finder from './Finder';
import Minihost2Loader from './Minihost2Loader';
import Minihost3Loader from './Minihost3Loader';

import ipcDispatch from '../common/ipcDispatch';

import { validateConfig } from '/@common/schema';
import { enqueueSnackbar, setFlashing, setProgress } from '/@renderer/store/flasherSlice';
import type { GmibWindowParams } from '/@common/WindowParams';
import { waitForSessionReady } from './sessionConnection';

export type { Address };

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:preload`);
const RESTART_DELAY = 3000;

let isConnected = false;
let isStarting = false;
let isDisposed = false;
let isOnline = false;
let restartTimeout: ReturnType<typeof setTimeout> | undefined;
let offlineTimeout: ReturnType<typeof setTimeout> | undefined;
let startupController: AbortController | undefined;
let sessionAttempt = 0;
let sessionVersion: string | undefined;
let connectionError: string | undefined;

const mibsReady = initializeExternalMibs();
const session = getNibusSession(port, host);

session.on('log', line => {
  ipcDispatch(addLog(line));
});

const addForeign = new Promise<boolean>(resolve => {
  ipcRenderer.once('gmib-params', (_, params: GmibWindowParams) => {
    resolve(Boolean(Reflect.get(params, import.meta.env.VITE_ANNOUNCE_NOVASTAR)));
  });
});

type PropEntity = [name: string, state: ValueState];

const getDeviceProp =
  (device: IDevice) =>
  (idOrName: string | number): PropEntity => {
    const error = device.getError(idOrName);
    const unknownError: unknown = error;
    const name = device.getName(idOrName);
    return [
      name,
      {
        status: error ? 'failed' : device.isDirty(idOrName) ? 'pending' : 'succeeded',
        value: device[name],
        error: unknownError instanceof Error ? unknownError.message : undefined,
        raw: device.getRawValue(idOrName),
      },
    ];
  };

const getProps = (device: IDevice, idsOrNames?: (number | string)[]): DeviceProps => {
  const proto = Reflect.getPrototypeOf(device) ?? {};
  const names =
    idsOrNames ??
    (Reflect.getMetadata('mibProperties', proto) as string[]).filter(name =>
      Reflect.getMetadata('isReadable', proto, name),
    );
  const getProp = getDeviceProp(device);
  return Object.fromEntries<ValueState>(names.map(getProp));
};

export { findMibByType };

export const reloadDevices = session.reloadDevices.bind(session);

export const setLogLevel = session.setLogLevel.bind(session);

type Version = Omit<VersionInfo, 'connection'> & {
  owner?: DeviceId;
};

export const ping = async (address: string): Promise<[-1, undefined] | [number, Version]> => {
  const [timeout, version] = await session.ping(address);
  if (version === undefined) return [timeout, undefined];
  const { connection, ...props } = version;
  return [timeout, { ...props, owner: connection.owner?.id }];
};

const deviceWriters = new WeakMap<IDevice, ReturnType<typeof createDeviceWriter>>();

const getDeviceWriter = (device: IDevice, deviceId: DeviceId) => {
  const existing = deviceWriters.get(device);
  if (existing && existing.connection === device.connection) return existing;
  const getProp = getDeviceProp(device);
  const writer = createDeviceWriter(
    device,
    () => findDeviceById(deviceId) === device,
    name => ipcDispatch(updateProperty([deviceId, ...getProp(name)])),
    (ids, failed) => {
      if (!ids.length) return;
      const props = getProps(device, ids);
      for (const id of ids) {
        const prop = props[device.getName(id)];
        if (failed.includes(id) && prop.status !== 'succeeded') {
          prop.status = 'failed';
          prop.error = 'Ошибка записи';
        }
      }
      ipcDispatch(updateProps([deviceId, props]));
    },
  );
  deviceWriters.set(device, writer);
  return writer;
};

export const setDeviceValue = (deviceId: DeviceId) => {
  const device = findDeviceById(deviceId);
  return async (name: string, value: ValueType): Promise<void> => {
    if (!device || findDeviceById(deviceId) !== device) throw new Error('Устройство отключено');
    return getDeviceWriter(device, deviceId).set(name, value);
  };
};

export const sendConfig = debounce((state: Record<string, unknown>): void => {
  const { loading: _, ...config } = state;
  if (!validateConfig(config)) debug('error while validate config');
  session.saveConfig(configForHost(config, sessionVersion ?? remoteVersion, isRemoteSession));
}, 500);

const getChildren = (parent: IDevice): IDevice[] =>
  session.devices.get().filter(device => device.connection?.owner === parent && device !== parent);

export function createDevice(parent: DeviceId, address: string, mib: string): void;
export function createDevice(
  parent: DeviceId,
  address: string,
  type: number,
  version?: number,
): void;
export function createDevice(
  parent: DeviceId,
  address: string,
  typeOrMib: string | number,
  version?: number,
): void {
  const device =
    typeof typeOrMib === 'number'
      ? session.devices.create(address, typeOrMib, version)
      : session.devices.create(address, typeOrMib);
  const parentDevice = session.devices.findById(parent);
  if (parentDevice) {
    device.connection = parentDevice.connection;
  }
  setTimeout(() => ipcDispatch(setParent([device.id, parent])), 0);
}

export const reloadDevice = async (deviceId: DeviceId): Promise<void> => {
  const device = findDeviceById(deviceId);
  if (!device) {
    ipcDispatch(removeDevice(deviceId));
    return;
  }
  if (!device.connection) return;
  const reportFailure = (reason: string): void => {
    const message = 'Не удалось обновить свойства';
    log.warn(`NiBUS ${device.address}: ${message}`, reason);
    ipcDispatch(setDeviceError([deviceId, message]));
  };
  ipcDispatch(deviceBusy(deviceId));
  try {
    await device.read();
    const props = getProps(device);
    ipcDispatch(updateProps([deviceId, props]));
    // NiBUS can resolve readAll with an error on every readable property.
    const values = Object.values(props);
    if (values.length && values.every(value => value.status === 'failed')) {
      const reasons = new Set(values.map(value => value.error).filter(Boolean));
      reportFailure([...reasons].join(', ') || 'Ошибка чтения всех свойств');
    } else {
      ipcDispatch(setDeviceError([deviceId]));
    }
  } catch (error) {
    reportFailure(toErrorMessage(error));
    throw error;
  } finally {
    ipcDispatch(deviceReady(deviceId));
  }
};

export const releaseDevice = (deviceId: DeviceId): void => {
  const device = findDeviceById(deviceId);
  if (!device) {
    ipcDispatch(removeDevice(deviceId));
    return;
  }
  device.release();
};

const pureConnections: Record<string, { connection?: INibusConnection; listen?: boolean }> = {};

const getStorage = (): string[] => {
  const listeners = window.localStorage.getItem('playerListeners');
  if (listeners && listeners.startsWith('['))
    try {
      return JSON.parse(listeners) as string[];
    } catch (e) {
      console.error('PlayerListeners error:', e);
    }
  return [];
};

const updateStorage = (): void => {
  const listeners = new Set<string>(getStorage());
  Object.values(pureConnections).forEach(({ connection, listen }) => {
    if (connection) {
      if (!listen) listeners.delete(connection.path);
      else listeners.add(connection.path);
    }
  });
  window.localStorage.setItem('playerListeners', JSON.stringify([...listeners]));
};
function scheduleSessionStart(): void {
  if (isDisposed || restartTimeout) return;
  restartTimeout = setTimeout(() => {
    restartTimeout = undefined;
    startSession();
  }, RESTART_DELAY);
}

function openSession(): void {
  void mibsReady.then(startSession);
}

function startSession() {
  if (isStarting || isConnected || isDisposed) return;
  const currentAttempt = ++sessionAttempt;
  sessionVersion = undefined;
  connectionError = undefined;
  isStarting = true;
  const controller = new AbortController();
  startupController = controller;
  const addConnectionHandler = (): void => {
    ipcDispatch(setPortCount(session.ports));
  };
  const removeConnectionHandler = (connection: INibusConnection): void => {
    const [path] = Object.entries(pureConnections).find(([_, conn]) => conn === connection) ?? [];
    if (path) delete pureConnections[path];
    ipcDispatch(setPortCount(session.ports));
    ipcDispatch(connectionClosed(connection.path));
  };
  const foundHandler: FoundListener = ({ address, connection }) => {
    void (async () => {
      debug('found: %s on %s', JSON.stringify(connection.description), address.toString());
      try {
        if (connection.description.mib) {
          session.devices.create(address, connection.description.mib, connection);
        } else {
          const { version, type } = (await connection.getVersion(address)) ?? {};
          type != null && session.devices.create(address, type, version, connection);
        }
      } catch (e) {
        debug('error in found handler', e);
      }
    })();
  };
  const pureConnectionHandler = (connection: INibusConnection): void => {
    pureConnections[connection.path] = {
      connection,
      listen: getStorage().includes(connection.path),
    };
    ipcDispatch(
      addDevice({
        id: nanoid(),
        address: '',
        mib: '',
        connected: true,
        path: connection.path,
        isEmptyAddress: true,
        props: {},
        category: 'c22',
        isLinkingDevice: true,
        isBusy: 0,
      }),
    );
  };
  const newDeviceHandler = (device: IDevice): void => {
    void (async () => {
      const { id: deviceId, address, connection } = device;
      const connectedHandler = (): void => {
        ipcDispatch(setConnected([deviceId, !!device.connection]));
      };
      const disconnectedHandler = (): void => {
        device.release();
      };
      const addressHandler = (prev: Address, value: Address): void => {
        ipcDispatch(changeAddress([deviceId, value.toString()]));
      };
      const releaseHandler = (): void => {
        device.off('connected', connectedHandler);
        device.off('disconnected', disconnectedHandler);
        device.off('release', releaseHandler);
        device.off('addressChanged', addressHandler);
      };
      device.on('connected', connectedHandler);
      device.on('disconnected', disconnectedHandler);
      device.on('release', releaseHandler);
      device.on('addressChanged', addressHandler);

      const mib = Reflect.getMetadata('mib', device);
      const proto = Reflect.getPrototypeOf(device) ?? {};
      const mibProperties = (Reflect.getMetadata('mibProperties', proto) ?? []) as string[];
      const properties = Object.fromEntries(
        mibProperties.map<[string, PropMetaInfo]>(name => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const getPropMeta = (key: string): any => Reflect.getMetadata(key, proto, name);
          return [
            name,
            {
              id: device.getId(name),
              displayName: getPropMeta('displayName'),
              isReadable: getPropMeta('isReadable'),
              isWritable: getPropMeta('isWritable'),
              type: getPropMeta('type'),
              simpleType: getPropMeta('simpleType'),
              category: getPropMeta('category'),
              rank: getPropMeta('rank'),
              unit: getPropMeta('unit'),
              min: getPropMeta('min'),
              max: getPropMeta('max'),
              step: getPropMeta('step'),
              enumeration: getPropMeta('enum'),
              convertFrom: getPropMeta('convertFrom'),
            },
          ];
        }),
      );
      const mibKey = getMibKey(proto, mib);
      const mibInfo: MibInfo = {
        key: mibKey,
        properties,
        disableBatchReading: Reflect.getMetadata('disableBatchReading', proto),
      };
      ipcDispatch(addMib(mibInfo));
      const entity: DeviceState = {
        id: deviceId,
        address: address.toString(),
        connected: !!connection,
        path: connection?.path,
        mib,
        mibKey,
        isEmptyAddress: address.isEmpty,
        props: getProps(device),
        isBusy: 0,
      };
      if (connection?.owner === device) {
        entity.isLinkingDevice = connection.description.link;
        entity.category = connection.description.category;
        if (entity.isLinkingDevice) {
          const idleHandler = () => {
            const [older] = sortBy(getChildren(device), 'lastActivity');
            if (older) void older.ping();
          };
          connection.on('idle', idleHandler);
          connection.once('close', () => {
            connection.off('idle', idleHandler);
          });
        }
      }
      ipcDispatch(addDevice(entity));
      await reloadDevice(deviceId);
    })().catch(error => debug('NiBUS device initialization failed: %s', toErrorMessage(error)));
  };
  const deleteDeviceHandler = (device: IDevice): void => {
    try {
      ipcDispatch(removeDevice(device.id));
    } catch (e) {
      debug(toErrorMessage(e));
    }
  };

  const configHandler = (config: Record<string, unknown>): void => {
    // const data = convertCfgFrom(config);
    const data = config as Config;
    if (!validateConfig(data)) debug('Invalid configuration data received');
    sessionVersion = data.version;
    ipcDispatch(updateConfig(data));
  };

  const healthHandler = (health: Record<string, unknown>): void => {
    // debug(`health ${JSON.stringify(health)}`);
    ipcDispatch(setCurrentHealth(health as Health));
  };

  const hostHandler = (hostArgs: Host): void => {
    ipcDispatch(setHostDescription(hostArgs));
  };

  const onlineHandler = (online: boolean): void => {
    if (online) {
      isOnline = true;
      connectionError = undefined;
      clearTimeout(offlineTimeout);
      offlineTimeout = undefined;
    } else if (isOnline) {
      isOnline = false;
      connectionError = 'Сервер NIBUS перестал отвечать';
      clearTimeout(offlineTimeout);
      offlineTimeout = setTimeout(() => {
        offlineTimeout = undefined;
        if (!isOnline && !isDisposed) session.close();
      }, RESTART_DELAY);
    }
    ipcDispatch(setOnline(online));
  };

  const displaysHandler = (displays: Display[]): void => {
    ipcDispatch(setDisplays(displays));
  };

  // TODO: REMOTE
  const addForeignDeviceHandler = ({ portInfo: { path }, description }: PortArg): void => {
    if (description.category !== 'novastar') return;
    void Promise.all([addForeign, initialized])
      .then(async ([enabled, authenticated]) => {
        if (!enabled || !authenticated || isDisposed || sessionAttempt !== currentAttempt) return;
        const response = await fetch(`http://${host}:${port + 1}/api/novastar/serial`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            authorization: `Bearer ${getSecret()}`,
          },
          body: JSON.stringify({ path, port }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
      })
      .catch(error => debug(`Could not connect NovaStar port ${path}: ${toErrorMessage(error)}`));
  };

  const sensorsState = new Map<string, Omit<SensorsData, 'address'>>();

  const saveImpl = memoize((address: string) =>
    debounce(() => {
      const data = sensorsState.get(address);
      if (data) {
        ipcRenderer.send('sensors', { address, ...data });
        sensorsState.delete(address);
      }
    }, 1000),
  );

  const saveSensor = ({ address, ...props }: SensorsData) => {
    const state = sensorsState.get(address) ?? {};
    sensorsState.set(address, { ...state, ...props });
    saveImpl(address)();
  };

  const informationListener: NibusSessionEvents['informationReport'] = (
    connection,
    { id, value, source },
  ) => {
    const address = source.toString();
    switch (id) {
      case ILLUMINATION:
        ipcDispatch(
          pushSensorValue({
            kind: 'illuminance',
            address,
            value,
          }),
        );
        if (!isRemoteSession) saveSensor({ address, illuminance: value });
        break;
      case TEMPERATURE:
        ipcDispatch(
          pushSensorValue({
            kind: 'temperature',
            address,
            value,
          }),
        );
        if (!isRemoteSession) saveSensor({ address, temperature: value });
        break;
      default:
        break;
    }
  };

  session.on('displays', displaysHandler);
  session.on('online', onlineHandler);
  session.on('add', addConnectionHandler);
  session.on('remove', removeConnectionHandler);
  session.on('found', foundHandler);
  session.on('pureConnection', pureConnectionHandler);
  // session.on('logLevel', logLevelHandler);
  session.on('config', configHandler);
  session.once('host', hostHandler);
  session.on('informationReport', informationListener);
  if (!isRemoteSession) session.on('foreign', addForeignDeviceHandler);
  session.on('health', healthHandler);
  session.devices.on('new', newDeviceHandler);
  session.devices.on('delete', deleteDeviceHandler);
  const release = (): void => {
    if (sessionAttempt !== currentAttempt) return;
    session.off('close', release);
    sessionAttempt += 1;
    isConnected = false;
    isStarting = false;
    startupController = undefined;
    isOnline = false;
    clearTimeout(offlineTimeout);
    offlineTimeout = undefined;
    session.off('displays', displaysHandler);
    session.off('online', onlineHandler);
    session.off('add', addConnectionHandler);
    session.off('remove', removeConnectionHandler);
    session.off('found', foundHandler);
    session.off('pureConnection', pureConnectionHandler);
    session.off('config', configHandler);
    session.off('host', hostHandler);
    session.off('informationReport', informationListener);
    session.off('foreign', addForeignDeviceHandler);
    session.off('health', healthHandler);
    session.devices.off('new', newDeviceHandler);
    session.devices.off('delete', deleteDeviceHandler);
    ipcDispatch(releaseSession());
    if (!isDisposed) {
      ipcDispatch(
        setStatus({
          status: 'failed',
          portCount: 0,
          error: connectionError ?? 'Соединение с сервером NIBUS закрыто',
        }),
      );
    }
    scheduleSessionStart();
  };
  session.once('close', release);
  ipcDispatch(
    setStatus({
      status: 'pending',
      error: undefined,
      portCount: 0,
    }),
  );
  void waitForSessionReady(session, controller.signal)
    .then(ports => {
      if (isDisposed || sessionAttempt !== currentAttempt) return;
      isConnected = true;
      isStarting = false;
      startupController = undefined;
      ipcDispatch(
        setStatus({
          status: 'succeeded',
          portCount: ports,
          error: undefined,
        }),
      );
    })
    .catch((e: Error) => {
      if (isDisposed) return;
      if (sessionAttempt !== currentAttempt) {
        if (sessionAttempt === currentAttempt + 1) {
          ipcDispatch(
            setStatus({
              status: 'failed',
              portCount: 0,
              error: e.message,
            }),
          );
        }
        return;
      }
      isStarting = false;
      startupController = undefined;
      connectionError = e.message;
      if (isRemoteSession) ipcRenderer.send('startLocalNibus');
      else debug(`error while start session: ${e.message}`);
      session.close();
      if (sessionAttempt === currentAttempt) release();
    });
}

const closeSession = (): void => {
  if (isDisposed) return;
  isDisposed = true;
  startupController?.abort();
  startupController = undefined;
  clearTimeout(restartTimeout);
  restartTimeout = undefined;
  clearTimeout(offlineTimeout);
  offlineTimeout = undefined;
  session.close();
};

window.addEventListener('beforeunload', closeSession, { once: true });
if (document.readyState === 'complete') openSession();
else window.addEventListener('load', openSession, { once: true });

export const writeToStorage = async (deviceId: DeviceId): Promise<boolean> => {
  const device = findDeviceById(deviceId);
  if (!device) {
    ipcDispatch(removeDevice(deviceId));
    return false;
  }
  const mib: string = Reflect.getMetadata('mib', device);
  if (mib !== 'minihost4') return false;
  const { connection } = device;
  await deviceWriters.get(device)?.wait();
  if (
    !connection ||
    connection.isClosed ||
    device.connection !== connection ||
    findDeviceById(deviceId) !== device
  )
    return false;
  const response = await device.execute('save_mibs');
  if (!response || Array.isArray(response) || response.status !== 0) {
    log.warn(`NiBUS ${device.address}: save_mibs`, response);
    return false;
  }
  return true;
};

const finder = new Finder();

finder.on('start', () => {
  ipcDispatch(resetDetected());
  ipcDispatch(setSearching(true));
});

finder.on('finish', () => {
  ipcDispatch(setSearching(false));
});

finder.on('found', info => {
  ipcDispatch(addDetected(info));
});

export const findDevices = finder.run.bind(finder);

export const cancelSearch = finder.cancel.bind(finder);

ipcRenderer.on('serviceUp', (event, remoteHost: RemoteHost) => {
  // debug('serviceUp');
  ipcDispatch(addRemoteHost(remoteHost));
});

ipcRenderer.on('serviceDown', (event, remoteHost: RemoteHost) => {
  // debug('serviceDown');
  ipcDispatch(removeRemoteHost(getRemoteId(remoteHost)));
});

ipcRenderer.on('reloadDevices', reloadDevices);

type SaveTelemetry = (x: number, y: number, temperature: number) => void;

// History keys use the address, even when a device reconnects with a new id.
const lastTelemetryTimestamp = new Map<string, number>();

const startTelemetry = (address: string): SaveTelemetry => {
  const previous = lastTelemetryTimestamp.get(address);
  const now = Date.now();
  const timestamp = previous === undefined ? now : Math.max(now, previous + 1);
  lastTelemetryTimestamp.set(address, timestamp);
  return (x, y, temperature) => {
    ipcRenderer.send('addTelemetry', { timestamp, address, x, y, temperature });
  };
};

export const telemetry = memoize((id: DeviceId): NibusTelemetry => {
  const device = findDeviceById(id);
  if (!device) {
    telemetry.cache.delete(id);
    throw new Error(`Unknown device: ${id}`);
  }
  device.once('release', () => telemetry.cache.delete(id));
  const mib = Reflect.getMetadata('mib', device);
  if (!supportsMinihostTelemetry(mib)) {
    debug('Telemetry is not supported, mib: %s', mib);
    const err = new Error('Опрос модулей не поддерживается');
    return { start: () => Promise.reject(err), cancel: () => Promise.reject(err) };
  }
  const loader = mib === 'minihost3' ? new Minihost3Loader(id) : new Minihost2Loader(id);
  return {
    start(options, cb) {
      const saver = isRemoteSession ? () => {} : startTelemetry(device.address.toString());
      const onColumn = (column: Modules): void => {
        cb?.(prev => [...prev, ...column]);
        column.forEach(module => {
          const temperature = getModuleTemperature(module);
          if (temperature !== undefined) saver(module.x, module.y, temperature);
        });
      };
      cb?.([]);
      ipcDispatch(deviceBusy(id));
      return loader.run({ ...options, onColumn }).finally(() => {
        ipcDispatch(deviceReady(id));
      });
    },
    cancel() {
      return loader.cancel();
    },
  };
});

export const getBrightnessHistory = session.getBrightnessHistory.bind(session);

// Keep at most three success messages per device when verifying a whole screen.
const visibleModuleResults = 3;

let flashing = false;

async function runFlash(operation: () => Promise<void>): Promise<void> {
  if (flashing) throw new Error('Дождитесь окончания прошивки.');
  flashing = true;
  try {
    ipcDispatch(setProgress(0));
    ipcDispatch(setFlashing(true));
    await operation();
  } finally {
    flashing = false;
    ipcDispatch(setFlashing(false));
    ipcDispatch(setProgress(0));
  }
}

function checkCharonSupport(): void {
  if (!supportsFeature('charonFirmware', sessionVersion ?? remoteVersion, isRemoteSession))
    throw new Error('Для обновления Charon нужен удалённый GMIB 5.8.0 или новее.');
}

export const inspectCharonFirmware = async (filename: string) => {
  checkCharonSupport();
  return inspectFirmware(filename);
};

export const flashCharon = (
  target: Pick<DeviceState, 'id' | 'address' | 'path'>,
  filename: string,
  sha256: string,
): Promise<void> =>
  runFlash(async () => {
    checkCharonSupport();
    const device = findDeviceById(target.id);
    if (
      !device ||
      device.address.toString() !== target.address ||
      (target.path && device.connection?.path !== target.path)
    )
      throw new Error('Адрес или подключение Charon изменились. Проверьте выбранное устройство.');
    const updated = await updateCharon(device, filename, sha256, percent =>
      ipcDispatch(setProgress(percent)),
    );
    void reloadDevice(updated.id).catch(error => debug('Charon: %s', toErrorMessage(error)));
  });

const flashMinihost = (
  id: DeviceId,
  kind: Kind | false,
  filename: string | undefined,
  moduleSelect?: number,
): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const flasher = new Flasher(id);
    if (!kind) {
      resolve(flasher.resetModule(moduleSelect ?? 0xffff));
      return;
    }
    if (!filename) {
      reject(new Error('Не выбран файл прошивки'));
      return;
    }
    let total = 0;
    let current = 0;
    let successes = 0;
    flasher.once('error', error => {
      flasher.removeAllListeners();
      reject(error);
    });
    flasher.once('finish', () => {
      flasher.removeAllListeners();
      resolve();
    });
    flasher.on('tick', ({ length, offset }) => {
      if (offset !== undefined) current = offset;
      else if (length !== undefined) current += length;
      if (total) ipcDispatch(setProgress(Math.min(100, (current * 100) / total)));
    });
    flasher.on('module', ({ x, y, msg, moduleSelect: target }) => {
      if (msg) log.warn(`Minihost ${id} (${x}, ${y}), ${kind}: ${msg}`);
      const result = msg ? `error-${target}` : `ok-${successes++ % visibleModuleResults}`;
      ipcDispatch(
        enqueueSnackbar({
          id,
          kind,
          filename,
          moduleSelect: target,
          message: msg ? msg.split(/[\r\n]/, 1)[0].slice(0, 76) : `Модуль (${x}, ${y}) проверен`,
          options: {
            key: `flash-${id}-${result}`,
            persist: Boolean(msg),
            variant: msg ? 'error' : 'success',
          },
        }),
      );
    });
    try {
      total = flasher.flash(kind, filename, moduleSelect).total;
    } catch (error) {
      flasher.removeAllListeners();
      reject(error instanceof Error ? error : new Error(toErrorMessage(error)));
    }
  });

export const flash = (...args: Parameters<typeof flashMinihost>): Promise<void> =>
  runFlash(async () => {
    try {
      await flashMinihost(...args);
    } catch (error) {
      const [id, kind, filename, moduleSelect] = args;
      log.warn(
        `Minihost ${id}: ${kind || 'reset'}, module=${moduleSelect}, file=${filename}`,
        toErrorMessage(error),
      );
      throw new Error(kind ? 'Не удалось обновить прошивку' : 'Не удалось сбросить модуль');
    }
  });

export const addPlayerListener = (path: string): void => {
  if (pureConnections[path]) pureConnections[path].listen = true;
  updateStorage();
};

export const removePlayerListener = (path: string): void => {
  if (pureConnections[path]) pureConnections[path].listen = false;
  updateStorage();
};

export const hasPlayerListener = (path: string): boolean => pureConnections[path]?.listen === true;

type NibusSocket = {
  socket: Socket;
};

const textEncoder = new TextEncoder();
const sendPlayerState = (
  event: string,
  player: string,
  data: Exclude<unknown, undefined>,
): void => {
  Object.values(pureConnections).forEach(({ connection, listen }) => {
    if (connection && listen) {
      const { socket } = connection as unknown as NibusSocket;
      if (socket) {
        socket.write(
          textEncoder.encode(
            `event: ${event}\r\nplayer: ${player}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`,
          ),
        );
      }
    }
  });
};

ipcRenderer.on('player:position', (event, player: string, position: string) => {
  sendPlayerState('position', player, position);
});

ipcRenderer.on('player:duration', (event, player: string, duration: string) => {
  if (duration !== '0') sendPlayerState('duration', player, duration);
});

ipcRenderer.on('player:current', (event, player: string, current: string) => {
  sendPlayerState('current', player, current);
});

ipcRenderer.on('player:state', (event, player: string, state: string) => {
  sendPlayerState('state', player, state);
});
