import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { isCharonService, type NibusAdvertisement, type NibusService } from '@nibus/service';
import debugFactory from 'debug';

import { supportsFeature } from '/@common/capabilities';
import type bonjour from './bonjour';
import type { RemoteService } from './bonjour';
import { CharonRelay, type NibusTarget } from './charonRelay';
import {
  compareMasterElectionPeers,
  type MasterElectionPeer,
  parseMasterElectionPeer,
} from './masterElection';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:charon`);
const serviceType = 'gmib-charon';
type Discovery = Pick<typeof bonjour, 'find' | 'publish'>;
type Candidate = MasterElectionPeer & { target?: NibusTarget };
type Identity = { identifier: string; version: string; rank: number };
type Subscription = { target: NibusTarget; names: Set<string> };

// A single DNS-SD record identifies both the visible gateway and the NiBUS
// endpoint. Do not infer ownership by joining two independently expiring lists.
function candidates(remotes: RemoteService[], local: string) {
  const best = new Map<string, Candidate>();
  for (const { txt, port, referer } of remotes) {
    const peer = parseMasterElectionPeer(txt);
    const host = referer.address;
    const first = Number(host.split('.')[0]);
    if (
      !txt.gateway ||
      (txt.role !== 'master' && txt.role !== 'candidate') ||
      !peer.identifier ||
      peer.identifier === local ||
      !peer.version ||
      !supportsFeature('charonMaster', peer.version, true) ||
      !Number.isFinite(peer.rank) ||
      !isIPv4(host) ||
      first === 0 ||
      first === 127 ||
      first >= 224 ||
      !Number.isInteger(port) ||
      port <= 0 ||
      port > 65535 ||
      port === 9761
    )
      continue;
    const name = txt.gateway.toLowerCase();
    if (preferred(peer, best.get(name))) best.set(name, { ...peer, target: { host, port } });
  }
  return best;
}

// Prefer the existing NovaStar master where it sees this gateway. Hosts
// without NovaStar (including private USB mode) can still share NiBUS.
function preferred(peer: MasterElectionPeer, other?: MasterElectionPeer): boolean {
  if (!other) return true;
  if (peer.role !== other.role) return peer.role === 'master';
  return compareMasterElectionPeers(peer, other) > 0;
}

export class CharonMaster {
  private context?: {
    service: NibusService;
    identity: Identity;
    discovery: Discovery;
    browser: ReturnType<Discovery['find']>;
  };
  private readonly ads = new Map<string, ReturnType<Discovery['publish']>>();
  private readonly gateways = new Map<string, NibusAdvertisement>();
  private readonly relays = new Map<string, CharonRelay>();
  private readonly pending = new Map<string, NodeJS.Timeout>();
  private readonly direct = new Set<string>();
  private refresh?: NodeJS.Timeout;
  private localMaster = false;

  start(service: NibusService, identity: Identity, discovery: Discovery): void {
    const browser = discovery.find({ type: serviceType });
    this.context = { service, identity, discovery, browser };
    browser.on('up', this.select);
    browser.on('update', this.select);
    browser.on('down', this.select);
    this.refresh = setInterval(() => browser.update(), 30000).unref();
    this.select();
  }

  setLocalMaster(active: boolean): void {
    if (this.localMaster === active) return;
    this.localMaster = active;
    this.ads.forEach(ad => ad.stop());
    this.ads.clear();
    this.announce();
    this.select();
  }

  sync(services: readonly NibusAdvertisement[]): void {
    if (!this.context) return;
    this.gateways.clear();
    for (const service of services) {
      if (isCharonService(service) && service.port === 9761) {
        this.gateways.set(service.name.toLowerCase(), service);
      }
    }
    this.announce();
    this.select();
    // An mDNS announcement is a one-shot hint to retry a dropped gateway.
    this.gateways.forEach((service, name) => {
      if (service.announced) this.gateways.set(name, { ...service, announced: false });
    });
  }

  private announce(): void {
    if (!this.context) return;
    const { service, identity, discovery } = this.context;
    for (const [gateway, ad] of this.ads) {
      if (this.gateways.has(gateway)) continue;
      this.ads.delete(gateway);
      ad.stop();
    }
    const { identifier, version, rank } = identity;
    for (const gateway of this.gateways.keys()) {
      if (this.ads.has(gateway)) continue;
      const role = this.localMaster ? 'master' : 'candidate';
      // Keep the DNS name stable on promotion/demotion. Even if the goodbye
      // is lost, the next TXT record replaces the old role for this host.
      const id = createHash('sha256')
        .update(JSON.stringify([identifier, gateway]))
        .digest('hex')
        .slice(0, 24);
      const name = `gmib-charon-${id}`;
      this.ads.set(
        gateway,
        discovery.publish({
          name,
          host: name + '.local',
          type: serviceType,
          port: service.port,
          probe: false,
          txt: {
            gateway,
            identifier,
            version,
            role,
            rank: String(rank),
            candidateRank: String(rank),
          },
        }),
      );
    }
  }

  private select = (): void => {
    if (!this.context) return;
    const { identity, browser, service } = this.context;
    const best = candidates(browser.services, identity.identifier);
    const local: Candidate = { ...identity, role: this.localMaster ? 'master' : 'candidate' };
    for (const name of this.gateways.keys()) {
      if (preferred(local, best.get(name))) best.set(name, local);
    }
    for (const [name, timer] of this.pending) {
      if (best.get(name) === local) continue;
      clearTimeout(timer);
      this.pending.delete(name);
    }
    for (const name of this.direct) if (best.get(name) !== local) this.direct.delete(name);
    this.syncDirect();

    const subscriptions = new Map<string, Subscription>();
    for (const [name, owner] of best) {
      if (owner.target) {
        const { host, port } = owner.target;
        const key = `${host}:${port}`;
        const subscription = subscriptions.get(key) ?? {
          target: owner.target,
          names: new Set<string>(),
        };
        subscription.names.add(name);
        subscriptions.set(key, subscription);
      } else if (!this.direct.has(name) && !this.pending.has(name)) {
        // Wait for simultaneous announcements and for the previous owner to release the gateway.
        this.pending.set(
          name,
          setTimeout(() => {
            this.pending.delete(name);
            this.direct.add(name);
            debug('Serving Charon %s locally', name);
            this.syncDirect();
          }, 3000).unref(),
        );
      }
    }
    // Retire old paths before publishing replacements, including when two
    // already connected peers exchange gateways.
    for (const [key, relay] of this.relays) {
      const current = subscriptions.get(key);
      if (current) relay.select(current.names);
      else {
        this.relays.delete(key);
        relay.close();
      }
    }
    for (const [key, { target, names }] of subscriptions) {
      const relay = this.relays.get(key);
      if (relay) relay.publish();
      else this.relays.set(key, new CharonRelay(service.server, target, names));
    }
  };

  private syncDirect(): void {
    this.context?.service.syncCharonGateways(
      [...this.gateways.values()].filter(gateway => this.direct.has(gateway.name.toLowerCase())),
    );
  }

  stop(): void {
    clearInterval(this.refresh);
    this.context?.browser.stop();
    this.context?.service.syncCharonGateways([]);
    this.context = undefined;
    this.pending.forEach(timer => clearTimeout(timer));
    this.pending.clear();
    this.direct.clear();
    this.relays.forEach(relay => relay.close());
    this.relays.clear();
    this.gateways.clear();
    this.ads.forEach(ad => ad.stop());
    this.ads.clear();
  }
}
