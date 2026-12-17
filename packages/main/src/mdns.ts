import { app } from 'electron';
import { isIPv4, type Socket } from 'net';
import os from 'os';
import { isDeepStrictEqual } from 'node:util';
import type { RemoteInfo } from 'node:dgram';
import type { MulticastDNS, QueryOutgoingPacket, ResponsePacket } from 'multicast-dns';

import { isCharonService, type NibusService } from '@nibus/service';
import debugFactory from 'debug';

import type { RemoteHost } from '/@common/helpers';
import { notEmpty } from '/@common/helpers';

import localConfig from './localConfig';
import bonjour from './bonjour';
import { type NibusEndpoint, NibusRecords } from './nibusMdns';
import { getMainWindow, waitWebContents } from './mainWindow';
import master from './MasterBrowser';
import { areSameRemoteHost } from './remoteHost';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:mdns`);

const refreshInterval = 30_000;
let updateTimer: NodeJS.Timeout | undefined;
let services = new Map<string, NibusEndpoint>();
type DiscoverySink = Pick<NibusService, 'server' | 'syncCharonGateways'>;
let nibus: DiscoverySink | undefined;

const remoteHosts = new Map<string, RemoteHost>();

const remoteServiceChangeListeners = new Set<() => void>();

const emitRemoteServicesChanged = (): void => {
  remoteServiceChangeListeners.forEach(listener => listener());
};

export const onRemoteServicesChanged = (listener: () => void): (() => void) => {
  remoteServiceChangeListeners.add(listener);
  if (remoteHosts.size > 0) setImmediate(listener);
  return () => remoteServiceChangeListeners.delete(listener);
};

export const getRemoteHosts = (): RemoteHost[] => [...remoteHosts.values()];

const getLocalAddresses = (): string[] =>
  Object.values(os.networkInterfaces())
    .filter(notEmpty)
    .flat()
    .map(({ address }) => address);

const pickRemoteAddresses = (svc: NibusEndpoint): string[] => {
  const localAddresses = getLocalAddresses();
  return Array.from(new Set([svc.referer.address, ...(svc.addresses ?? [])])).filter(
    address => !localAddresses.includes(address) && isIPv4(address),
  );
};

const rememberGmibService = (svc: NibusEndpoint): void => {
  master.registerGmibAddresses(svc.fqdn, [svc.referer.address, ...pickRemoteAddresses(svc)]);
};

export const pickRemoteService = (svc: NibusEndpoint): RemoteHost | undefined => {
  if (isCharonService(svc)) return undefined;
  const addresses = pickRemoteAddresses(svc);
  if (addresses.length === 0) return undefined;
  const { port, host, txt } = svc;
  const address = addresses.includes(svc.referer.address) ? svc.referer.address : addresses[0];
  return {
    name: (txt?.original ?? host).replace(/\.local\.?$/, ''),
    version: txt?.version ?? 'N/A',
    address,
    port,
    platform: txt?.platform,
    arch: txt?.arch,
    osVersion: txt?.osVersion ?? txt?.osversion,
  };
};

function updateRemoteHost(fqdn: string, svc?: NibusEndpoint): void {
  if (svc && !isCharonService(svc)) rememberGmibService(svc);
  else master.unregisterGmibAddresses(fqdn);
  const previous = remoteHosts.get(fqdn);
  const remote = svc && pickRemoteService(svc);
  if (previous && (!remote || !areSameRemoteHost(previous, remote))) {
    remoteHosts.delete(fqdn);
    getMainWindow()?.webContents.send('serviceDown', previous);
    debug(`serviceDown ${JSON.stringify(previous)}`);
  }
  if (remote) {
    remoteHosts.set(fqdn, remote);
    getMainWindow()?.webContents.send('serviceUp', remote);
    if (!previous || !areSameRemoteHost(previous, remote)) {
      debug(`serviceUp ${JSON.stringify(remote)}`);
    }
  }
  if (remote || previous) emitRemoteServicesChanged();
}

type Observation = { endpoint: NibusEndpoint; revision: number };
let revision = 0;

function refresh(response?: { transport: MulticastDNS; announced: ReadonlySet<string> }): void {
  const query = !response;
  const latest = new Map<string, Observation>();
  for (const source of interfaces.values()) {
    const questions: QueryOutgoingPacket['questions'] = [];
    const current = new Map<string, Observation>();
    for (const endpoint of source.records.snapshot(query ? questions : undefined)) {
      const key = endpoint.fqdn;
      const previous = source.observations.get(key);
      // A stale copy from a second interface must not mask a DHCP change.
      const observation =
        previous && isDeepStrictEqual(previous.endpoint, endpoint)
          ? previous
          : { endpoint, revision: ++revision };
      current.set(key, observation);
      if ((latest.get(key)?.revision ?? 0) < observation.revision) latest.set(key, observation);
    }
    source.observations = current;
    if (query) source.transport.query(questions);
  }
  const next = new Map([...latest].map(([key, { endpoint }]) => [key, endpoint]));
  const announced = new Set<NibusEndpoint>();
  if (response) {
    const received = interfaces.get(response.transport)?.observations;
    for (const key of response.announced) {
      const endpoint = next.get(key);
      // An incomplete or stale copy on another interface cannot confirm this endpoint.
      if (
        endpoint &&
        isCharonService(endpoint) &&
        isDeepStrictEqual(received?.get(key)?.endpoint, endpoint)
      ) {
        announced.add(endpoint);
      }
    }
  }
  const changed = !isDeepStrictEqual(services, next);
  if (!changed && !announced.size) return;
  const previous = services;
  services = next;
  nibus?.syncCharonGateways(
    Array.from(services.values(), svc => (announced.has(svc) ? { ...svc, announced: true } : svc)),
  );
  if (!changed) return;
  for (const key of previous.keys()) {
    if (!next.has(key)) updateRemoteHost(key);
  }
  next.forEach((svc, key) => {
    if (!isDeepStrictEqual(previous.get(key), svc)) updateRemoteHost(key, svc);
  });
}

function listen(transport: MulticastDNS) {
  const records = new NibusRecords();
  const receive = (packet: ResponsePacket, sender: RemoteInfo) => {
    refresh({ transport, announced: records.receive(packet, sender) });
  };
  transport.on('response', receive);
  return { transport, records, receive, observations: new Map<string, Observation>() };
}

const interfaces = new Map<MulticastDNS, ReturnType<typeof listen>>();
const poll = (): void => {
  const active = bonjour.getDiscoveryTransports();
  for (const [transport, source] of interfaces) {
    if (!active.includes(transport)) {
      transport.off('response', source.receive);
      interfaces.delete(transport);
    }
  }
  for (const transport of active) {
    if (!interfaces.has(transport)) interfaces.set(transport, listen(transport));
  }
  refresh();
};

// The existing reload request is routed to the selected host, including remote sessions.
export function bindNibusDiscovery(service: DiscoverySink): () => void {
  nibus = service;
  service.syncCharonGateways([...services.values()]);
  const reload = (socket: Socket) => {
    poll();
    // The NiBUS detector only announces newly attached ports. After a master
    // change the local session also needs to register already open USB bridges.
    for (const port of Object.values(service.server.ports)) {
      const info = port.toJSON();
      if (info.description.category !== 'novastar' || !info.description.foreign) continue;
      void service.server.send(socket, 'add', info).catch(error => {
        debug(`Could not announce NovaStar port ${info.portInfo.path}: ${error}`);
      });
    }
  };
  service.server.on('client:reloadDevices', reload);
  return () => {
    service.server.off('client:reloadDevices', reload);
    nibus = undefined;
  };
}

const unsubscribeHosts = localConfig.onDidChange('hosts', () => {
  if (updateTimer) poll();
});

const stop = (): void => {
  clearInterval(updateTimer);
  unsubscribeHosts();
  for (const { transport, receive } of interfaces.values()) transport.off('response', receive);
  interfaces.clear();
};

app.once('ready', () => {
  poll();
  updateTimer = setInterval(poll, refreshInterval);
  updateTimer.unref();
  void waitWebContents().then(() => {
    remoteHosts.forEach(host => getMainWindow()?.webContents.send('serviceUp', host));
  });
});

app.once('will-quit', stop);
