import { app, ipcMain } from 'electron';
import { isIPv4 } from 'node:net';

import debugFactory from 'debug';
import express from 'express';
import type { Request, Response } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import type { RequestHandler } from 'http-proxy-middleware';

import master, { isLocalhost } from './MasterBrowser';
import bonjour, { type RemoteService } from './bonjour';
import config, { port as currentPort } from './config';
import localConfig from './localConfig';
import { hasLocalNovastarTransport } from './localNovastarTransport';
import {
  compareMasterElectionPeers,
  getLegacyCompatibleMasterRank,
  type MasterElectionPeer,
  type MasterElectionRole,
  parseMasterElectionPeer,
  shouldYieldMasterRole,
} from './masterElection';
import { waitWebContents } from './mainWindow';
import { getGmibServiceHostname, getNovastarServiceName } from './serviceIdentity';

import generateSignature from '/@common/generateSignature';
import { supportsFeature } from '/@common/capabilities';
import Deferred from '/@common/Deferred';

import relaunch from './relaunch';
import { getOutgoingSecret } from './secret';

type ProxyOptions = {
  readonly fqdn: string;
  readonly host: string;
  readonly port: number;
  readonly identifier: string;
  readonly rank: number;
  readonly version?: string;
};

type Proxy = RequestHandler<Request, Response> &
  ProxyOptions & {
    secret(value: bigint): void;
  };

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:proxy`);

let masterProxy: Proxy | undefined;

const MASTER_ELECTION_SETTLE_MS = 3000;
const MASTER_CONNECT_TIMEOUT_MS = 5000;
const MASTER_BROWSER_REFRESH_MS = 30000;
const LOCAL_TRANSPORT_REFRESH_MS = 5000;

const delay = (timeout: number) =>
  new Promise<void>(resolve => {
    setTimeout(resolve, timeout);
  });

const rank = master.rank;
const version = import.meta.env.VITE_APP_VERSION;
const legacyMasterRank = getLegacyCompatibleMasterRank(version, rank);
const identifier = localConfig.get('identifier');
const commonServiceTxt = {
  candidateRank: rank.toString(),
  identifier,
  version,
};
const candidateServiceTxt = {
  ...commonServiceTxt,
  role: 'candidate',
  // Older GMIB versions only understand rank/rang. A candidate must never displace their master.
  rang: '-1',
  rank: '-1',
};
const masterServiceTxt = {
  ...commonServiceTxt,
  role: 'master',
  rang: legacyMasterRank.toString(),
  rank: legacyMasterRank.toString(),
};
let service: ReturnType<typeof bonjour.publish> | undefined;

let timeout: NodeJS.Timeout | undefined;

const disableNet = config.get('disableNet');

let serviceActive = false;
let serviceRole: MasterElectionRole = 'candidate';

const stopMasterService = async (): Promise<void> => {
  const currentService = service;
  if (!serviceActive || !currentService) return;
  serviceActive = false;
  master.charon.setLocalMaster(false);
  await new Promise<void>(resolve => currentService.stop(resolve));
};

const advertiseMasterService = (): void => {
  serviceRole = 'candidate';
  if (service) {
    service.updateTxt(candidateServiceTxt);
    if (!serviceActive) service.start();
  } else {
    const nextService = bonjour.publish({
      name: getNovastarServiceName(identifier),
      host: getGmibServiceHostname(identifier),
      type: 'novastar',
      port: currentPort,
      txt: candidateServiceTxt,
    });
    service = nextService;
  }
  serviceActive = true;
};

const promoteMasterService = (): void => {
  serviceRole = 'master';
  master.charon.setLocalMaster(true);
  service?.updateTxt(masterServiceTxt);
};

const browser = bonjour.find({ type: 'novastar' });
const browserUpdateTimer = setInterval(() => browser.update(), MASTER_BROWSER_REFRESH_MS);
browserUpdateTimer.unref();

let isMaster = false;
let isClosing = false;
let useLocalNovastar = hasLocalNovastarTransport();

let ready = new Deferred();
// Startup already registers the local ports through the NiBUS session.
let lastMaster: string | undefined = 'local';

const masterReady = (): void => {
  ready.resolve();
  // A candidate can be promoted via a TXT update. Refresh once when the destination
  // changes, not on every announcement or connection retry to an unreachable master.
  const destination = masterProxy?.fqdn ?? 'local';
  if (destination === lastMaster) return;
  lastMaster = destination;
  void waitWebContents().then(webContents => {
    if (!isClosing && !webContents.isDestroyed() && destination === lastMaster) {
      webContents.send('reloadDevices');
    }
  });
};

const getRemotePeer = (remote: RemoteService): MasterElectionPeer =>
  parseMasterElectionPeer(remote.txt);

const getLocalPeer = (): MasterElectionPeer => ({
  role: serviceRole,
  rank: serviceRole === 'master' ? legacyMasterRank : rank,
  identifier,
  version,
});

// An mDNS reflector sends the packet from its own address. The A records
// belong to the GMIB host named by SRV. Prefer the sender only on a direct link.
const getMasterHost = ({ addresses, referer }: RemoteService): string => {
  const advertised = addresses.filter(isIPv4);
  return advertised.includes(referer.address)
    ? referer.address
    : (advertised[0] ?? referer.address);
};

const isLocalService = (remote: RemoteService): boolean =>
  remote.txt.identifier === identifier || isLocalhost(getMasterHost(remote));

const rememberRemoteGmib = (remote: RemoteService): void => {
  const addresses = remote.addresses.filter(isIPv4);
  if (!addresses.length) addresses.push(remote.referer.address);
  master.registerGmibAddresses(
    remote.fqdn,
    addresses.filter(address => !isLocalhost(address)),
  );
};

const forgetRemoteGmib = (remote: RemoteService): void => {
  master.unregisterGmibAddresses(remote.fqdn);
};

const selectStrongest = (
  remotes: RemoteService[],
  role: MasterElectionRole = 'master',
): RemoteService | undefined =>
  remotes
    .filter(remote => getRemotePeer(remote).role === role && !isLocalService(remote))
    .sort((left, right) =>
      compareMasterElectionPeers(getRemotePeer(right), getRemotePeer(left)),
    )[0];

let election: Promise<void> | undefined;

const tryCreateMasterBrowser = () => {
  if (election || isClosing || isMaster || masterProxy || useLocalNovastar) return;
  clearTimeout(timeout);
  // expire() emits 'down' synchronously. Finish that pass and set the election guard
  // before requesting another mDNS update.
  election = Promise.resolve()
    .then(() => {
      if (isClosing || masterProxy || useLocalNovastar) return;
      browser.update();
      advertiseMasterService();
    })
    .then(() => delay(MASTER_ELECTION_SETTLE_MS))
    .then(async () => {
      if (!serviceActive) return;
      const strongestMaster = selectStrongest(browser.services);
      const strongestCandidate = selectStrongest(browser.services, 'candidate');
      const strongest = strongestMaster ?? strongestCandidate;
      if (strongest && shouldYieldMasterRole(getLocalPeer(), getRemotePeer(strongest))) {
        debug(
          `yield to ${getRemotePeer(strongest).role} ${getMasterHost(strongest)}:${strongest.port}`,
        );
        await stopMasterService();

        rememberRemoteGmib(strongest);
        if (getRemotePeer(strongest).role === 'master') createProxy(strongest);
        isMaster = false;
        await master.close();
        // debug(`close MBR: ${rank}`);
      } else {
        debug(`select local master ${rank}`);
        isMaster = true;
        promoteMasterService();
        try {
          master.open();
          masterProxy = undefined;
        } catch (err) {
          debug(`error while master open: ${err}`);
        }
        masterReady();
      }
    })
    .catch(err => {
      debug(`master election error: ${(err as Error).message}`);
      void stopMasterService();
    })
    .finally(() => {
      election = undefined;
    });
};

const retryMasterElection = (): void => {
  const currentElection = election;
  if (!currentElection) {
    tryCreateMasterBrowser();
    return;
  }
  void currentElection.finally(() => {
    if (!isMaster && !masterProxy && !selectStrongest(browser.services)) {
      tryCreateMasterBrowser();
    }
  });
};

if (useLocalNovastar) {
  isMaster = true;
  master.open();
  ready.resolve();
} else if (!disableNet) {
  timeout = setTimeout(tryCreateMasterBrowser, 5000).unref();
} else {
  ready.resolve();
  isMaster = true;
}

config.onDidChange('disableNet', (_newValue, oldValue) => {
  if (oldValue != null && import.meta.env.PROD) {
    debug('relaunch...');
    relaunch();
  }
});

const createProxy = (remote: RemoteService) => {
  rememberRemoteGmib(remote);
  const host = getMasterHost(remote);
  const { port } = remote;
  const { identifier } = remote.txt;
  // const { host, port, identifier } = opts;
  const remoteTarget = `${host}:${port}`;
  const remotePath = '/api/novastar';
  let secret: Buffer | undefined;
  void getOutgoingSecret(identifier).then(value => {
    secret = value;
  });
  const handler = createProxyMiddleware<Request, Response>({
    target: `http://${remoteTarget}${remotePath}`,
    changeOrigin: true,
    on: {
      proxyReq: (proxyReq, req) => {
        // Only bound the TCP handshake. A connected controller may need much longer
        // for a configuration write or a firmware update.
        if (proxyReq.socket?.connecting) {
          const timer = setTimeout(() => {
            proxyReq.destroy(new Error('NovaStar master connection timed out'));
          }, MASTER_CONNECT_TIMEOUT_MS).unref();
          const clear = () => clearTimeout(timer);
          proxyReq.socket.once('connect', clear);
          proxyReq.once('close', clear);
        }
        if (secret) {
          const now = Date.now();
          proxyReq.setHeader('X-NI-Identifier', localConfig.get('identifier'));
          proxyReq.setHeader('X-NI-Timestamp', now.toString());
          proxyReq.setHeader(
            'X-NI-Signature',
            generateSignature(secret, req.method, `${remotePath}${req.url}`, now, req.body),
          );
        }
        proxyReq.removeHeader('authorization');
        /**
         * https://github.com/chimurai/http-proxy-middleware/issues/40#issuecomment-249430255
         */
        if (req.body) {
          const body = JSON.stringify(req.body);
          proxyReq.setHeader('Content-Type', 'application/json');
          proxyReq.setHeader('Content-Length', Buffer.byteLength(body));
          proxyReq.write(body);
        }
      },
      proxyRes: proxyRes => {
        // eslint-disable-next-line no-param-reassign
        proxyRes.headers['x-ni-identifier'] = identifier;
        // eslint-disable-next-line no-param-reassign
        proxyRes.headers['x-from'] = remoteTarget;
        // debug(`<<${req.method} ${req.url}`);
      },
      error: (err, _req, res) => {
        debug(`proxy error: ${err}`);
        // A custom error handler replaces http-proxy-middleware's response handler.
        if (!res.destroyed && !res.writableEnded) {
          if ('writeHead' in res && !res.headersSent) {
            res.writeHead(502);
            res.end();
          } else {
            res.destroy();
          }
        }
        // Concurrent requests can fail after a new master has already taken over.
        if (masterProxy !== handler || isClosing) return;
        masterProxy = undefined;
        ready = new Deferred();
        clearTimeout(timeout);
        timeout = setTimeout(tryCreateMasterBrowser, MASTER_ELECTION_SETTLE_MS).unref();
      },
    },
  });
  masterProxy = Object.assign(handler, {
    fqdn: remote.fqdn,
    host,
    port,
    identifier,
    rank: getRemotePeer(remote).rank,
    version: getRemotePeer(remote).version,
    secret: (value: bigint) => {
      secret = Buffer.from(value.toString(16), 'hex');
    },
  });
  masterReady();
};

const handleRemoteService = (remote: RemoteService, updated = false): void => {
  void (async () => {
    const remotePeer = getRemotePeer(remote);
    debug(
      `master service ${updated ? 'update' : 'up'} ${getMasterHost(remote)}:${remote.port} ` +
        `(${remotePeer.role})`,
    );
    rememberRemoteGmib(remote);
    if (isLocalService(remote) || disableNet || useLocalNovastar) return;
    if (remotePeer.role === 'master') clearTimeout(timeout);
    if (serviceActive && shouldYieldMasterRole(getLocalPeer(), remotePeer)) {
      await stopMasterService();
      isMaster = false;
      await master.close();
      // debug(`close MBR: ${rank}`);
    }
    const currentProxyPeer: MasterElectionPeer | undefined = masterProxy && {
      role: 'master',
      rank: masterProxy.rank,
      identifier: masterProxy.identifier,
      version: masterProxy.version,
    };
    if (
      !isMaster &&
      remotePeer.role === 'master' &&
      (!currentProxyPeer || compareMasterElectionPeers(remotePeer, currentProxyPeer) > 0)
    ) {
      createProxy(remote);
    }
  })();
};

browser.on('up', remote => handleRemoteService(remote));
browser.on('update', remote => handleRemoteService(remote, true));

browser.on('down', remote => {
  debug(`master service down ${getMasterHost(remote)}:${remote.port}`);
  forgetRemoteGmib(remote);
  if (lastMaster === remote.fqdn) lastMaster = undefined;
  if (isMaster || useLocalNovastar) return;

  // The final expiry may arrive on a different interface than the first announcement.
  if (masterProxy?.fqdn === remote.fqdn) {
    const strongest = selectStrongest(browser.services);
    if (strongest) {
      createProxy(strongest);
    } else {
      masterProxy = undefined;
      ready = new Deferred();
      retryMasterElection();
    }
  } else if (!masterProxy && !selectStrongest(browser.services)) {
    retryMasterElection();
  }
});

const localTransportTimer = setInterval(() => {
  if (useLocalNovastar || !hasLocalNovastarTransport()) return;
  useLocalNovastar = true;
  clearTimeout(timeout);
  void stopMasterService().finally(() => {
    if (isClosing) return;
    masterProxy = undefined;
    isMaster = true;
    // A new Taurus network interface must not drop an existing NiBUS serial bridge.
    if (!master.open()) {
      void master.discover().catch(error => debug(`Local NovaStar discovery failed: ${error}`));
    }
    masterReady();
    debug('using local NovaStar transport');
  });
}, LOCAL_TRANSPORT_REFRESH_MS);
localTransportTimer.unref();

app.on('before-quit', () => {
  if (isClosing) return;
  isClosing = true;
  clearTimeout(timeout);
  clearInterval(browserUpdateTimer);
  clearInterval(localTransportTimer);
  try {
    void master.close();
    serviceActive = false;
  } catch (err) {
    debug(`error while close: ${(err as Error).message}`);
  }
});

ipcMain.on('setRemoteSecret', (_, identifier: string, secret: bigint | null) => {
  if (masterProxy && masterProxy.identifier === identifier && secret) masterProxy.secret(secret);
});

function novastarFeature(method: string, path: string) {
  if (path === '/configuration/calibration' || path === '/configuration/taurus/calibration')
    return 'novastarCardCalibration';
  if (path === '/configuration/diagnose-ethernet' || path === '/configuration/start-ethernet')
    return 'novastarEthernetDiagnostics';
  if (path.startsWith('/configuration/taurus/')) return 'taurusConfiguration';
  if (path.startsWith('/configuration/')) return 'novastarConfiguration';
  if (method === 'PUT' && path === '/taurus/mapping') return 'taurusMapping';
  if (method === 'PUT' && path === '/mapping') return 'novastarMapping';
  return undefined;
}

const middleware = express.Router();

middleware.use('/novastar', async (req, res, next) => {
  await ready.promise;
  if (masterProxy) {
    const feature = novastarFeature(req.method, req.path);
    if (feature && !supportsFeature(feature, masterProxy.version, true)) {
      res.sendStatus(404);
      return;
    }
    void masterProxy(req, res, next);
  } else {
    next();
  }
});

export default middleware;
