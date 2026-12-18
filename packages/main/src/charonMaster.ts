import { createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { isCharonService, type NibusAdvertisement, type NibusService } from '@nibus/service';
import debugFactory from 'debug';

import { supportsFeature } from '/@common/capabilities';
import { type CharonEntry, type CharonList, isCharonAddress } from '/@common/charon';
import type bonjour from './bonjour';
import type { RemoteService } from './bonjour';
import { getServiceHosts } from './bonjourInterface';
import { prepareCharon } from './charonGreeting';
import { charonPath, CharonRelay, type NibusTarget } from './charonRelay';
import {
  compareMasterElectionPeers,
  type MasterElectionPeer,
  parseMasterElectionPeer,
} from './masterElection';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:charon`);
const serviceType = 'gmib-charon';
type Discovery = Pick<typeof bonjour, 'find' | 'publish'>;
type Candidate = MasterElectionPeer & { targets?: NibusTarget[]; provisional: boolean };
type Advertisement = {
  record: ReturnType<Discovery['publish']>;
  provisional: boolean;
  owner?: string;
};
type Identity = { identifier: string; version: string; rank: number };
type Subscription = { targets: NibusTarget[]; addresses: Set<string> };
type Busy = { target?: NibusTarget; timer?: NodeJS.Timeout; verified?: boolean };

export function localAddresses(): Set<string> {
  return new Set(
    Object.values(networkInterfaces()).flatMap(iface => iface?.map(ip => ip.address) ?? []),
  );
}

function ownerTarget(host: string, gateway: string): NibusTarget | undefined {
  if (!isCharonAddress(host) || host === gateway || localAddresses().has(host)) return undefined;
  // BUSY reports the TCP peer, not the ephemeral source port of its connection.
  return { host, port: 9001 };
}

// All participants elect by gateway IP, including a manual entry with no DNS-SD name.
// A candidate redirected by BUSY tells its followers where the physical port lives.
function candidates(remotes: RemoteService[], local: string) {
  const best = new Map<string, Candidate>();
  const own = localAddresses();
  for (const remote of remotes) {
    const { txt, port } = remote;
    const peer = { ...parseMasterElectionPeer(txt), provisional: txt.provisional === '1' };
    const address = txt.gateway;
    if (
      !isCharonAddress(address) ||
      (txt.role !== 'master' && txt.role !== 'candidate') ||
      !peer.identifier ||
      peer.identifier === local ||
      !peer.version ||
      !supportsFeature('charonMaster', peer.version, true) ||
      !Number.isFinite(peer.rank) ||
      !Number.isInteger(port) ||
      port <= 0 ||
      port > 65535 ||
      port === 9761
    )
      continue;
    if (!preferred(peer, best.get(address))) continue;
    if (txt.owner) {
      const target = ownerTarget(txt.owner, address);
      if (target) best.set(address, { ...peer, targets: [target] });
      continue;
    }
    const targets = getServiceHosts(remote)
      .filter(host => isCharonAddress(host) && host !== address && !own.has(host))
      .map(host => ({ host, port }));
    if (targets.length) best.set(address, { ...peer, targets });
  }
  return best;
}

// Prefer the existing NovaStar master where it sees this gateway. Hosts
// without NovaStar (including private USB mode) can still share NiBUS.
function preferred(peer: Candidate, other?: Candidate): boolean {
  if (!other) return true;
  // Typing an IP does not prove that the gateway can be reached from this host.
  if (peer.provisional !== other.provisional) return !peer.provisional;
  if (peer.role !== other.role) return peer.role === 'master';
  return compareMasterElectionPeers(peer, other) > 0;
}

function manualGateway(address: string): NibusAdvertisement {
  const name = `Charon-${address}`;
  return {
    name,
    fqdn: name + '._nibus._tcp.local',
    addresses: [address],
    port: 9761,
    txt: { platform: 'Charon' },
  };
}

export class CharonMaster {
  private context?: {
    service: NibusService;
    identity: Identity;
    discovery: Discovery;
    browser: ReturnType<Discovery['find']>;
  };
  private readonly ads = new Map<string, Advertisement>();
  private readonly discovered = new Map<string, NibusAdvertisement>();
  private manual: ReadonlyMap<string, boolean> = new Map();
  private readonly gateways = new Map<string, NibusAdvertisement>();
  private readonly relays = new Map<string, CharonRelay>();
  private readonly pending = new Map<string, NodeJS.Timeout>();
  private readonly direct = new Set<string>();
  private readonly busy = new Map<string, Busy>();
  private refresh?: NodeJS.Timeout;
  private localMaster = false;

  start(service: NibusService, identity: Identity, discovery: Discovery): void {
    const browser = discovery.find({ type: serviceType });
    this.context = { service, identity, discovery, browser };
    this.context.service.prepareCharon = (socket, address, publish) => {
      const refresh = () => {
        if (this.context?.service === service && this.manual.has(address)) this.select();
      };
      return prepareCharon(
        socket,
        () => {
          publish();
          refresh();
          socket.once('close', refresh);
        },
        owner => {
          if (this.context?.service === service && this.direct.has(address) && !socket.destroyed)
            this.redirect(address, owner);
        },
      );
    };
    browser.on('up', this.select);
    browser.on('update', this.select);
    browser.on('down', this.select);
    this.refresh = setInterval(() => browser.update(), 30000).unref();
    this.reconcile();
  }

  setLocalMaster(active: boolean): void {
    if (this.localMaster === active) return;
    this.localMaster = active;
    this.ads.forEach(ad => ad.record.stop());
    this.ads.clear();
    this.select();
  }

  setManual(entries: ReadonlyMap<string, boolean>): void {
    this.manual = entries;
    this.reconcile();
  }

  list(): CharonList {
    const discovered = new Set(this.discovered.keys());
    const owners = new Map<string, string>();
    for (const relay of this.relays.values()) {
      for (const address of relay.addresses()) {
        discovered.add(address);
        owners.set(address, relay.target.host);
      }
    }
    const entry = (address: string): CharonEntry => {
      const remember = this.manual.get(address) ?? false;
      const path = charonPath(address);
      if (this.context?.service.server.ports[path]) return { address, remember, status: 'direct' };
      const owner = owners.get(address);
      if (owner) return { address, remember, status: 'relay', owner };
      const busy = this.busy.get(address);
      if (busy) return { address, remember, status: 'busy', owner: busy.target?.host };
      return { address, remember, status: 'waiting' };
    };
    return {
      manual: [...this.manual.keys()].map(entry),
      discovered: [...discovered].filter(ip => !this.manual.has(ip)).map(entry),
    };
  }

  sync(services: readonly NibusAdvertisement[]): void {
    if (!this.context) return;
    const previous = new Map([...this.discovered].map(([ip, svc]) => [svc.fqdn, ip]));
    const local = localAddresses();
    const usable = (ip: unknown): ip is string => isCharonAddress(ip) && !local.has(ip);
    this.discovered.clear();
    for (const service of services) {
      if (!isCharonService(service) || service.port !== 9761) continue;
      const addresses = service.addresses?.filter(usable) ?? [];
      const last = previous.get(service.fqdn);
      const address =
        last && addresses.includes(last) ? last : (addresses[0] ?? service.referer?.address);
      if (!usable(address)) continue;
      // NiBUS also remembers a preferred address per FQDN. Give it only the
      // address elected here, even if mDNS reordered several A records.
      this.discovered.set(address, {
        ...service,
        addresses: [address],
        referer: { address },
      });
    }
    this.reconcile();
    // A fresh announcement may expedite one retry, never a later manual edit.
    this.discovered.forEach((service, address) => {
      if (service.announced) {
        const cached = { ...service, announced: false };
        this.discovered.set(address, cached);
        this.gateways.set(address, cached);
      }
    });
  }

  private reconcile(): void {
    if (!this.context) return;
    const local = localAddresses();
    this.gateways.clear();
    this.discovered.forEach((service, address) => this.gateways.set(address, service));
    for (const address of this.manual.keys()) {
      if (!this.gateways.has(address) && !local.has(address))
        this.gateways.set(address, manualGateway(address));
    }
    this.select();
  }

  private clearBusy(address: string): void {
    clearTimeout(this.busy.get(address)?.timer);
    this.busy.delete(address);
  }

  private redirect(address: string, owner?: string): void {
    debug('Charon %s busy, peer %s', address, owner ?? 'unknown');
    // Remove this address from NiBUS's desired set synchronously, before its
    // close handler can start another direct connection.
    const target = owner ? ownerTarget(owner, address) : undefined;
    this.busy.set(address, { target });
    this.retryBusy(address, 15000);
    this.select();
  }

  private retryBusy(address: string, delay: number): void {
    const busy = this.busy.get(address);
    if (!busy) return;
    clearTimeout(busy.timer);
    busy.timer = setTimeout(() => {
      this.clearBusy(address);
      this.select();
    }, delay).unref();
  }

  private relayChanged = (address: string, available: boolean): void => {
    const busy = this.busy.get(address);
    if (!busy) return;
    if (!available) {
      // Give a transient loss of the master's control socket time to recover.
      this.retryBusy(address, 5000);
      return;
    }
    clearTimeout(busy.timer);
    busy.timer = undefined;
    // Only pass on a redirect once this peer has shown the matching direct port.
    busy.verified = true;
    this.announce();
  };

  private provisional(address: string): boolean {
    return (
      !this.discovered.has(address) &&
      !this.context?.service.server.ports[charonPath(address)] &&
      !this.busy.get(address)?.verified
    );
  }

  private announce(): void {
    if (!this.context) return;
    const { service, identity, discovery } = this.context;
    for (const [gateway, ad] of this.ads) {
      if (this.gateways.has(gateway)) continue;
      this.ads.delete(gateway);
      ad.record.stop();
    }
    const { identifier, version, rank } = identity;
    for (const gateway of this.gateways.keys()) {
      const role = this.localMaster ? 'master' : 'candidate';
      const busy = this.busy.get(gateway);
      const owner = busy?.verified ? busy.target?.host : undefined;
      const provisional = this.provisional(gateway);
      const current = this.ads.get(gateway);
      if (current?.provisional === provisional && current.owner === owner) continue;
      current?.record.stop();
      const id = createHash('sha256')
        .update(JSON.stringify([identifier, gateway]))
        .digest('hex')
        .slice(0, 24);
      const name = `gmib-charon-${id}`;
      const record = discovery.publish({
        name,
        host: name + '.local',
        type: serviceType,
        port: service.port,
        probe: false,
        txt: {
          gateway,
          ...(provisional ? { provisional: '1' } : {}),
          ...(owner ? { owner } : {}),
          identifier,
          version,
          role,
          rank: String(rank),
          candidateRank: String(rank),
        },
      });
      this.ads.set(gateway, { record, owner, provisional });
    }
  }

  private select = (): void => {
    if (!this.context) return;
    const { identity, browser, service } = this.context;
    const best = candidates(browser.services, identity.identifier);
    for (const address of this.gateways.keys()) {
      const local: Candidate = {
        ...identity,
        role: this.localMaster ? 'master' : 'candidate',
        provisional: this.provisional(address),
      };
      if (preferred(local, best.get(address))) best.set(address, local);
    }
    const selected = (address: string) => best.get(address)?.identifier === identity.identifier;
    for (const address of this.busy.keys()) {
      if (!selected(address)) this.clearBusy(address);
    }
    const eligible = (address: string) => selected(address) && !this.busy.has(address);
    for (const [address, timer] of this.pending) {
      if (eligible(address)) continue;
      clearTimeout(timer);
      this.pending.delete(address);
    }
    for (const address of this.direct) if (!eligible(address)) this.direct.delete(address);
    this.syncDirect();
    this.announce();

    const subscriptions = new Map<string, Subscription>();
    for (const [address, owner] of best) {
      const busy = this.busy.get(address)?.target;
      const targets = owner.targets ?? (busy && [busy]);
      if (targets) {
        // A records may arrive in a different order on every refresh.
        const key = targets
          .map(({ host, port }) => `${host}:${port}`)
          .sort()
          .join(',');
        const subscription = subscriptions.get(key) ?? { targets, addresses: new Set<string>() };
        subscription.addresses.add(address);
        subscriptions.set(key, subscription);
      } else if (eligible(address) && !this.direct.has(address) && !this.pending.has(address)) {
        // Wait for simultaneous announcements and for the previous owner to release the gateway.
        this.pending.set(
          address,
          setTimeout(() => {
            this.pending.delete(address);
            this.direct.add(address);
            debug('Serving Charon %s locally', address);
            this.syncDirect();
          }, 3000).unref(),
        );
      }
    }
    // Retire old paths before publishing replacements, including when two
    // already connected peers exchange gateways.
    for (const [key, relay] of this.relays) {
      const current = subscriptions.get(key);
      if (current) relay.select(current.addresses);
      else {
        this.relays.delete(key);
        relay.close();
      }
    }
    for (const [key, { targets, addresses }] of subscriptions) {
      const relay = this.relays.get(key);
      if (relay) relay.publish();
      else
        this.relays.set(
          key,
          new CharonRelay(service.server, targets, addresses, this.relayChanged),
        );
    }
  };

  private syncDirect(): void {
    this.context?.service.syncCharonGateways(
      [...this.gateways]
        .filter(([address]) => this.direct.has(address))
        .map(([, gateway]) => gateway),
    );
  }

  stop(): void {
    clearInterval(this.refresh);
    this.context?.browser.stop();
    this.context?.service.syncCharonGateways([]);
    if (this.context) this.context.service.prepareCharon = undefined;
    this.context = undefined;
    this.pending.forEach(timer => clearTimeout(timer));
    this.pending.clear();
    this.direct.clear();
    this.busy.forEach(busy => clearTimeout(busy.timer));
    this.busy.clear();
    this.relays.forEach(relay => relay.close());
    this.relays.clear();
    this.gateways.clear();
    this.discovered.clear();
    this.ads.forEach(ad => ad.record.stop());
    this.ads.clear();
  }
}
