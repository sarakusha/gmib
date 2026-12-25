import { app, ipcMain } from 'electron';
import { isIPv4 } from 'node:net';

import debugFactory from 'debug';
import express from 'express';
import type { Request, Response } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import type { RequestHandler } from 'http-proxy-middleware';

import master, { isLocalhost } from './MasterBrowser';
import bonjour, { type RemoteService } from './bonjour';
import { getServiceHosts } from './bonjourInterface';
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
import { openGmibLink } from './mainWindow';
import { requireLocalGmibSender } from './localGmibSender';
import { getGmibServiceHostname, getNovastarServiceName } from './serviceIdentity';

import generateSignature from '/@common/generateSignature';
import type { Novastar } from '/@common/novastar';
import { srpSessionKeyToBuffer } from '/@common/srp';
import { supportsFeature } from '/@common/capabilities';
import { isNovastarMasterPriority } from '/@common/config';
import Deferred from '/@common/Deferred';

import relaunch from './relaunch';
import { getOutgoingSecret } from './secret';

type ProxyOptions = {
  readonly fqdn: string;
  readonly host: string;
  hosts: string[];
  readonly port: number;
  readonly identifier: string;
  readonly version?: string;
  readonly credentialsReady: Promise<void>;
  getKey(): Buffer | undefined;
  secret(value: bigint): void;
};

type Proxy = ProxyOptions & {
  readonly forward: RequestHandler<Request, Response>;
  unavailable: boolean;
};

type MasterSnapshot = {
  proxy: Proxy;
  network: Novastar[];
  issue?: 'auth' | 'unavailable';
};

const pendingLists = new WeakMap<Proxy, Promise<MasterSnapshot>>();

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
const priorityEnabled = supportsFeature('novastarMasterPriority', version, true);
const readPriority = () => {
  const value = config.get('novastarMasterPriority');
  return priorityEnabled && isNovastarMasterPriority(value) ? value : 0;
};
let priority = readPriority();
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
const serviceTxt = (role: MasterElectionRole): Record<string, string> => ({
  ...(role === 'candidate' ? candidateServiceTxt : masterServiceTxt),
  ...(priorityEnabled ? { priority: String(priority) } : {}),
});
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
    service.updateTxt(serviceTxt('candidate'));
    if (!serviceActive) service.start();
  } else {
    const nextService = bonjour.publish({
      name: getNovastarServiceName(identifier),
      host: getGmibServiceHostname(identifier),
      type: 'novastar',
      port: currentPort,
      txt: serviceTxt('candidate'),
    });
    service = nextService;
  }
  serviceActive = true;
};

const promoteMasterService = (): void => {
  serviceRole = 'master';
  master.charon.setLocalMaster(true);
  service?.updateTxt(serviceTxt('master'));
};

const browser = bonjour.find({ type: 'novastar' });
const browserUpdateTimer = setInterval(() => browser.update(), MASTER_BROWSER_REFRESH_MS);
browserUpdateTimer.unref();

let isMaster = false;
let isClosing = false;
let useLocalNovastar = hasLocalNovastarTransport();

let ready = new Deferred();
const masterReady = (): void => {
  ready.resolve();
  // Only the network snapshot changed. USB belongs to this host for the entire session.
  master.emit('novastarSourceChanged');
};

const getRemotePeer = (remote: RemoteService): MasterElectionPeer =>
  parseMasterElectionPeer(remote.txt);

const getLocalPeer = (): MasterElectionPeer => ({
  role: serviceActive ? serviceRole : 'candidate',
  rank: serviceActive && serviceRole === 'master' ? legacyMasterRank : rank,
  priority,
  identifier,
  version,
});

const getMasterHosts = (remote: RemoteService): string[] =>
  getServiceHosts(remote).filter(address => isIPv4(address) && !isLocalhost(address));

const isLocalService = (remote: RemoteService): boolean =>
  remote.txt.identifier === identifier || !getMasterHosts(remote).length;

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
  role?: MasterElectionRole,
): RemoteService | undefined =>
  remotes
    .filter(remote => (!role || getRemotePeer(remote).role === role) && !isLocalService(remote))
    .sort((left, right) =>
      compareMasterElectionPeers(getRemotePeer(right), getRemotePeer(left)),
    )[0];

let election: Promise<void> | undefined;

const tryCreateMasterBrowser = () => {
  if (election || isClosing || isMaster || masterProxy || useLocalNovastar || disableNet) return;
  clearTimeout(timeout);
  // expire() emits 'down' synchronously. Finish that pass and set the election guard
  // before requesting another mDNS update.
  election = Promise.resolve()
    .then(() => {
      if (isClosing || masterProxy || useLocalNovastar) return;
      browser.update();
      if (!masterProxy && !isClosing && !useLocalNovastar) advertiseMasterService();
    })
    .then(() => delay(MASTER_ELECTION_SETTLE_MS))
    .then(async () => {
      if (!serviceActive || isClosing || useLocalNovastar || masterProxy) return;
      let strongest = selectStrongest(browser.services);
      if (
        strongest &&
        getRemotePeer(strongest).role === 'candidate' &&
        shouldYieldMasterRole(getLocalPeer(), getRemotePeer(strongest))
      ) {
        // A candidate can vanish without a goodbye. Do not block network commands
        // until mDNS expiry if it never promotes. A late winner still takes over.
        await delay(MASTER_ELECTION_SETTLE_MS);
        if (!serviceActive || isClosing || useLocalNovastar || masterProxy) return;
        strongest = selectStrongest(browser.services, 'master');
      }
      if (strongest && shouldYieldMasterRole(getLocalPeer(), getRemotePeer(strongest))) {
        debug(`yield to ${getRemotePeer(strongest).role} ${strongest.fqdn}:${strongest.port}`);
        // A stronger candidate may still be settling. Only proxy to a promoted host.
        void stopMasterService();
        if (getRemotePeer(strongest).role === 'master') createProxy(strongest);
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
    if (!isMaster && !masterProxy) tryCreateMasterBrowser();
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

const remotePath = '/api/novastar';

function signedHeaders(secret: Buffer | undefined, method: string, url: string, body?: unknown) {
  const headers: Record<string, string> = {};
  if (secret) {
    const now = Date.now();
    headers['X-NI-Identifier'] = identifier;
    headers['X-NI-Timestamp'] = String(now);
    headers['X-NI-Signature'] = generateSignature(secret, method, url, now, body);
  }
  return headers;
}

const bindProxy = (options: ProxyOptions): Proxy => {
  const { host, port, identifier, getKey } = options;
  const remoteTarget = `${host}:${port}`;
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
        // A remote operator's signature only authenticates that operator to this host.
        proxyReq.removeHeader('authorization');
        for (const header of ['X-NI-Identifier', 'X-NI-Timestamp', 'X-NI-Signature']) {
          proxyReq.removeHeader(header);
        }
        const signed = signedHeaders(getKey(), req.method, remotePath + req.url, req.body);
        for (const [name, value] of Object.entries(signed)) proxyReq.setHeader(name, value);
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
        // A failed request to the previous master must not reset its replacement.
        if (masterProxy?.forward !== handler || isClosing) return;
        // A command may already have reached the controller. Only refresh the
        // list, which can select a different address for future commands.
        if (masterProxy.hosts.length > 1) {
          master.emit('novastarSourceChanged');
          return;
        }
        releaseProxy();
        clearTimeout(timeout);
        timeout = setTimeout(tryCreateMasterBrowser, MASTER_ELECTION_SETTLE_MS).unref();
      },
    },
  });
  return { ...options, forward: handler, unavailable: false };
};

const createProxy = (remote: RemoteService, hosts = getMasterHosts(remote)) => {
  if (!hosts.length) return;
  rememberRemoteGmib(remote);
  const { identifier } = remote.txt;
  let secret: Buffer | undefined;
  const credentialsReady = getOutgoingSecret(identifier)
    .then(value => {
      // A login can complete while the initial database lookup is pending.
      secret ??= value;
    })
    .catch(() => debug('Cannot load NovaStar master credentials'));
  masterProxy = bindProxy({
    fqdn: remote.fqdn,
    host: hosts[0],
    hosts,
    port: remote.port,
    identifier,
    version: getRemotePeer(remote).version,
    credentialsReady,
    getKey: () => secret,
    secret: (value: bigint) => {
      secret = srpSessionKeyToBuffer(value);
    },
  });
  masterReady();
};

const releaseProxy = (): void => {
  if (!masterProxy) return;
  masterProxy = undefined;
  ready = new Deferred();
  master.emit('novastarSourceChanged');
};

// Compare the running masters on every announcement, including a lower priority
// published under the same name. An idle follower must be able to enter the
// election even when a master was found before the initial discovery timeout.
const reconcileMasters = (announcement?: RemoteService): void => {
  if (isClosing || disableNet || useLocalNovastar) return;
  const remotes = browser.services.filter(remote => remote.fqdn !== announcement?.fqdn);
  if (announcement) remotes.push(announcement);
  const strongest = selectStrongest(remotes, 'master');
  if (!strongest) {
    if (isMaster) return;
    releaseProxy();
    retryMasterElection();
    return;
  }
  clearTimeout(timeout);
  const peer = getRemotePeer(strongest);
  const local = getLocalPeer();
  if (!shouldYieldMasterRole(local, peer)) {
    if (isMaster || serviceActive) return;
    // Keep the legacy startup behavior for peers that don't understand priority.
    if (priorityEnabled && supportsFeature('novastarMasterPriority', peer.version, true)) {
      releaseProxy();
      retryMasterElection();
      return;
    }
  }

  if (serviceActive) {
    void stopMasterService();
    if (isMaster) {
      isMaster = false;
      void master.closeNetwork();
    }
  }
  const hosts = getMasterHosts(strongest);
  const current = masterProxy;
  if (
    current?.fqdn === strongest.fqdn &&
    current.identifier === peer.identifier &&
    current.port === strongest.port &&
    current.version === peer.version &&
    hosts.includes(current.host)
  ) {
    // Keep the selected route when the same master reorders its A records.
    const added = hosts.some(host => !current.hosts.includes(host));
    current.hosts = hosts;
    if (added && (current.unavailable || pendingLists.has(current)))
      master.emit('novastarSourceChanged');
    return;
  }
  createProxy(strongest, hosts);
};

const handleRemoteService = (remote: RemoteService): void => {
  rememberRemoteGmib(remote);
  if (isLocalService(remote) && masterProxy?.fqdn !== remote.fqdn) return;
  // Keep the old master serving until the winning candidate announces its promotion.
  if (getRemotePeer(remote).role === 'master' || masterProxy?.fqdn === remote.fqdn)
    reconcileMasters(remote);
};

browser.on('up', handleRemoteService);
browser.on('update', handleRemoteService);
browser.on('down', remote => {
  debug(`master service down ${remote.fqdn}:${remote.port}`);
  forgetRemoteGmib(remote);
  if (isLocalService(remote) || isMaster || (masterProxy && masterProxy.fqdn !== remote.fqdn))
    return;
  reconcileMasters();
});

config.onDidChange('novastarMasterPriority', () => {
  const next = readPriority();
  if (isClosing || disableNet || useLocalNovastar || next === priority) return;
  priority = next;
  reconcileMasters();
  if (serviceActive) service?.updateTxt(serviceTxt(serviceRole));
});

let switchingTransport = false;

const refreshLocalTransport = async (): Promise<void> => {
  if (isClosing || switchingTransport) return;
  let local = hasLocalNovastarTransport();
  if (local === useLocalNovastar) return;
  switchingTransport = true;
  try {
    if (local) {
      useLocalNovastar = true;
      clearTimeout(timeout);
      await stopMasterService();
    } else {
      // Keep elections suspended while the old network closes and mDNS expires
      // stale records. The serial USB bridges belong to this host throughout.
      await master.closeNetwork();
      if (isClosing) return;
      local = hasLocalNovastarTransport();
      if (!local) {
        if (disableNet) {
          useLocalNovastar = false;
          masterReady();
          return;
        }
        browser.update();
        priority = readPriority();
        ready = new Deferred();
        isMaster = false;
        useLocalNovastar = false;
        reconcileMasters();
        return;
      }
      // The cable came back during shutdown. Reopen locally without an election.
    }
    if (isClosing) return;
    if (!master.open()) {
      void master.discover().catch(error => debug(`Local NovaStar discovery failed: ${error}`));
    }
    masterProxy = undefined;
    isMaster = true;
    masterReady();
    debug('using local NovaStar transport');
  } catch (error) {
    if (local && !isClosing) {
      useLocalNovastar = false;
      isMaster = Boolean(disableNet);
      reconcileMasters();
    }
    throw error;
  } finally {
    switchingTransport = false;
  }
};

const localTransportTimer = setInterval(() => {
  void refreshLocalTransport().catch(error =>
    debug('NovaStar transport switch failed (local=%s): %O', useLocalNovastar, error),
  );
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

ipcMain.handle('openNovastarMaster', (event, address: unknown) => {
  requireLocalGmibSender(event);
  const proxy = masterProxy;
  if (!proxy || address !== proxy.host + ':' + proxy.port || !isIPv4(proxy.host) || proxy.port < 2)
    return false;
  // Reuse the normal remote GMIB login. The local window keeps its own bearer token.
  openGmibLink({ host: proxy.host, port: proxy.port - 1 });
  return true;
});

ipcMain.on('setRemoteSecret', (_, identifier: string, secret: bigint | null) => {
  if (masterProxy && masterProxy.identifier === identifier && secret) {
    masterProxy.secret(secret);
    pendingLists.delete(masterProxy);
    master.emit('novastarSourceChanged');
  }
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

// A serial address is host-local (/COM4, /dev/tty...) or a pre-5.8.2 NiBUS
// bridge (host/COM4). Never redirect a stale serial command to another machine.
const isSerialPath = (path: unknown): boolean =>
  typeof path === 'string' && (path.includes('/') || /^COM\d+$/i.test(path));

// HTTP errors are final, even if discarding the error body fails.
const getMasterResource = async (
  url: string,
  signal: AbortSignal,
  headers?: Record<string, string>,
) => {
  const response = await fetch(url, { headers, redirect: 'manual', signal });
  if (response.ok) return { status: response.status, body: await response.text() };
  await response.body?.cancel().catch(error => debug('Discarding %s: %s', url, error));
  return { status: response.status, body: undefined };
};

const canReadMaster = (proxy: Proxy) =>
  proxy === masterProxy && !isClosing && !switchingTransport && !useLocalNovastar;

const readMasterList = async (proxy: Proxy): Promise<MasterSnapshot> => {
  const hosts = [proxy.host, ...proxy.hosts.filter(host => host !== proxy.host)];
  const key = proxy.getKey();
  const current = (host: string) =>
    canReadMaster(proxy) && proxy.getKey() === key && proxy.hosts.includes(host);
  const deadline = performance.now() + MASTER_CONNECT_TIMEOUT_MS;
  for (const [index, host] of hosts.entries()) {
    if (!current(host)) continue;
    // Share one deadline. Unused time from a fast failure goes to the remaining routes.
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    const signal = AbortSignal.timeout(Math.ceil(remaining / (hosts.length - index)));
    const origin = `http://${host}:${proxy.port}`;
    let result;
    try {
      if (host !== proxy.host) {
        // An old DHCP lease may already belong to another GMIB. Check its
        // public identifier before sending a signed request or switching.
        if (!proxy.identifier) break;
        const identity = await getMasterResource(origin + '/api/identifier', signal);
        if (identity.body === undefined) break;
        if (identity.body.trim() !== proxy.identifier) {
          debug('Ignoring a different GMIB at %s', origin);
          continue;
        }
        if (!current(host)) continue;
      }
      result = await getMasterResource(
        origin + remotePath,
        signal,
        signedHeaders(key, 'GET', remotePath),
      );
    } catch (error) {
      debug('Cannot read NovaStar master list from %s: %O', origin, error);
      continue;
    }
    if (!current(host)) continue;
    let network: Novastar[] = [];
    if (result.body !== undefined) {
      try {
        const devices: Novastar[] = JSON.parse(result.body);
        if (!Array.isArray(devices) || devices.some(device => typeof device?.path !== 'string'))
          break;
        network = devices.filter(device => !device.isSerial && !isSerialPath(device.path));
      } catch (error) {
        debug('Invalid NovaStar master list from %s: %s', origin, error);
        break;
      }
    } else if (result.status !== 401) break;

    // A 401 is a reachable route for sign-in. Commands and the sign-in link
    // must use the same address the renderer gets in x-from for its socket.
    const selected = host === proxy.host ? proxy : bindProxy({ ...proxy, host });
    if (selected !== proxy) {
      debug('NovaStar master %s switched from %s to %s', proxy.fqdn, proxy.host, host);
      masterProxy = selected;
      master.emit('novastarSourceChanged');
    }
    return { proxy: selected, network, issue: result.status === 401 ? 'auth' : undefined };
  }
  // Do not restart the election on failure: it would trigger the same read again.
  return { proxy, network: [], issue: 'unavailable' };
};

// Multiple windows can request the same snapshot at once. Let one read decide
// the route, but sample local USB separately for each caller after it finishes.
const getProxiedList = async (proxy: Proxy, res: Response): Promise<void> => {
  await proxy.credentialsReady;
  const key = proxy.getKey();
  let snapshot: MasterSnapshot | undefined;
  if (canReadMaster(proxy)) {
    let pending = pendingLists.get(proxy);
    if (!pending) {
      pending = readMasterList(proxy).finally(() => {
        if (pendingLists.get(proxy) === pending) pendingLists.delete(proxy);
      });
      pendingLists.set(proxy, pending);
    }
    snapshot = await pending;
  }
  const local = await master.getLocalSerials();
  if (res.destroyed) return;
  if (!snapshot || !canReadMaster(snapshot.proxy) || snapshot.proxy.getKey() !== key) {
    res.json(local);
    return;
  }
  snapshot.proxy.unavailable = snapshot.issue === 'unavailable';
  res.setHeader('x-from', snapshot.proxy.host + ':' + snapshot.proxy.port);
  if (snapshot.issue) res.setHeader('x-novastar-status', snapshot.issue);
  res.json([...local, ...snapshot.network]);
};

const middleware = express.Router();

middleware.use('/novastar', async (req, res, next) => {
  // Local USB registration and every subsequent command must also work during elections.
  const path = (req.body as { path?: unknown } | undefined)?.path ?? req.query.path;
  if (req.path === '/serial' || isSerialPath(path)) {
    next();
    return;
  }
  if (req.method === 'GET' && req.path === '/') {
    // The master and access status can change without changing the JSON body.
    // A 304 for the same device list would retain stale headers in Chromium.
    res.setHeader('Cache-Control', 'no-store');
    if (masterProxy) await getProxiedList(masterProxy, res);
    else {
      // A standalone transport or disabled network is not an elected master.
      if (isMaster && serviceActive && serviceRole === 'master') {
        res.setHeader('x-novastar-status', 'master');
      }
      next();
    }
    return;
  }
  if (req.method === 'POST' && req.path === '/discover' && !isMaster) {
    void master.discoverSerial().catch(error => debug('Local USB discovery failed: %s', error));
  }
  await ready.promise;
  if (switchingTransport || isClosing) {
    res.sendStatus(503);
    return;
  }
  if (masterProxy) {
    const proxy = masterProxy;
    await proxy.credentialsReady;
    if (proxy !== masterProxy || switchingTransport || isClosing) {
      res.sendStatus(503);
      return;
    }
    const feature = novastarFeature(req.method, req.path);
    if (feature && !supportsFeature(feature, proxy.version, true)) {
      res.sendStatus(404);
      return;
    }
    void proxy.forward(req, res, next);
  } else {
    next();
  }
});

export default middleware;
