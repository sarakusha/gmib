import { app, type Event } from 'electron';
import fs from 'fs';
import os from 'node:os';

import { NibusService } from '@nibus/service';
import debugFactory from 'debug';
import log from 'electron-log';
import { Tail } from 'tail';
import tcpPortUsed from 'tcp-port-used';

import config from './config';
import bonjour from './bonjour';
import getAllDisplays from './getAllDisplays';
import { getBroadcastHealth } from './healthStorage';
import { getBrightnessHistoryOn } from './history';
import localConfig from './localConfig';
import master from './MasterBrowser';
import { bindNibusDiscovery } from './mdns';
import { getEffectiveLicenseConfig, preserveLicensedConfig } from './licenseConfigPolicy';
import { getLicenseState } from './licenseState';
import Reader from './reader';
import secret from './secret';
import { getGmibServiceHostname, getGmibServiceName } from './serviceIdentity';

import { type Config, configFromClient } from '/@common/config';

// import { updateScreens } from './updateScreens';

const reader = new Reader(200);

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:nibus`);
const identifier = localConfig.get('identifier');
const discoveryName = getGmibServiceName(identifier);
const discoveryHostname = getGmibServiceHostname(identifier);
// GMIB handles DNS-SD. NiBUS owns the TCP connection and the downstream bus.
const service = new NibusService({ discovery: false, charonDiscovery: false });
let unbindDiscovery: (() => void) | undefined;

let discoveryService: ReturnType<typeof bonjour.publish> | undefined;

export default { service } as const;

export const updateConfigStore = (update: (current: Config) => Config): Config => {
  const active = getLicenseState().status === 'active';
  const stored = config.store;
  const next = update(getEffectiveLicenseConfig(stored, active));
  config.store = preserveLicensedConfig(stored, next, active);
  const effective = getEffectiveLicenseConfig(config.store, active);
  void service.server.broadcast('config', effective).catch(handleNibusMessageError);
  return effective;
};

let isClosing = false;
let isClosed = false;

const handleNibusMessageError = (error: unknown): void => {
  if (!isClosing && !isClosed) {
    debug(
      `error while send nibus message: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

const closeNibus = async (): Promise<void> => {
  if (isClosed) return;
  if (!service) return;
  try {
    unbindDiscovery?.();
    unbindDiscovery = undefined;
    await Promise.all([
      service.stop(),
      new Promise<void>(resolve => {
        if (!discoveryService) {
          resolve();
          return;
        }
        discoveryService.stop(resolve);
        discoveryService = undefined;
      }),
    ]);
    isClosed = true;
    // service = undefined;
  } catch (e) {
    debug(`error while close nibus: ${(e as Error).message}`);
  }
};

const quitHandler = (event: Event): void => {
  if (isClosed || isClosing) return;
  event.preventDefault();
  isClosing = true;
  void closeNibus().finally(() => {
    app.quit();
  });
};

(async function startLocalNibus(): Promise<void> {
  const inUse = await tcpPortUsed.check(+(process.env.NIBUS_PORT ?? 9001));
  if (inUse) {
    debug('Port already in use');
    return;
  }

  service.server.on('connection', socket => {
    const file = log.transports.file.getFile().path;
    if (fs.existsSync(file)) {
      setTimeout(() => {
        void reader
          .read(file)
          .then(lines => {
            lines.forEach(line => {
              void service.server.send(socket, 'log', line).catch(handleNibusMessageError);
            });
          })
          .catch(handleNibusMessageError);
      }, 3000);
    }
    void service.server
      .send(
        socket,
        'config',
        getEffectiveLicenseConfig(config.store, getLicenseState().status === 'active'),
      )
      .catch(handleNibusMessageError);
    void service.server.send(socket, 'displays', getAllDisplays()).catch(handleNibusMessageError);
  });
  service.server.on('client:config', (socket, store) => {
    try {
      updateConfigStore(current => configFromClient(current, store as Config));
    } catch (err) {
      debug(`Error while save config: ${(err as Error).message}`, true);
      void service.server
        .send(
          socket,
          'config',
          getEffectiveLicenseConfig(config.store, getLicenseState().status === 'active'),
        )
        .catch(handleNibusMessageError);
    }
  });
  service.server.on('client:getBrightnessHistory', (socket, dt) => {
    if (dt != null)
      void getBrightnessHistoryOn(dt)
        .then(rows => service.server.send(socket, 'brightnessHistory', rows))
        .catch(handleNibusMessageError);
  });
  debug(`Starting local NIBUS as ${discoveryName} (${discoveryHostname})...`);
  await service.start(secret.toString('base64'));
  if (isClosing || isClosed) {
    await service.stop();
    return;
  }
  master.charon.start(
    service,
    {
      identifier,
      rank: master.rank,
      version: import.meta.env.VITE_APP_VERSION,
    },
    bonjour,
  );
  const unbind = bindNibusDiscovery({
    server: service.server,
    syncCharonGateways: services => master.charon.sync(services),
  });
  unbindDiscovery = () => {
    unbind();
    master.charon.stop();
  };
  discoveryService = bonjour.publish({
    name: discoveryName,
    host: discoveryHostname,
    type: 'nibus',
    port: service.port,
    txt: {
      version: import.meta.env.VITE_APP_VERSION,
      original: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      osVersion: os.version(),
    },
  });
  discoveryService.on('up', () => debug('service is published'));
  // sendStatusToWindow(`NiBUS started. Detection file: ${detectionPath}`);
})().catch(e => {
  debug(`Error while nibus starting: ${(e as Error).stack}`);
});

let lastHealth: number | undefined;

localConfig.onDidChange('health', health => {
  if (health && health.timestamp !== lastHealth) {
    lastHealth = health.timestamp;
    void service.server
      .broadcast('health', getBroadcastHealth(health))
      .catch(handleNibusMessageError);
  }
});

const tail = new Tail(log.transports.file.getFile().path);
tail.on('line', line => {
  void service.server.broadcast('log', line).catch(handleNibusMessageError);
});

// TODO: Screens
/*
app.once('ready', () => {
  const broadcastDisplays = (): void => {
    service?.server?.broadcast('displays', getAllDisplays());
    setTimeout(() => {
      const screens = config.get('screens');
      updateScreens(screens, screens);
    }, 3000).unref();
  };

  screen.on('display-added', broadcastDisplays);
  screen.on('display-removed', broadcastDisplays);
});
*/

app.on('before-quit', quitHandler);
