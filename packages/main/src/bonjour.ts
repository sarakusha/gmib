import { app } from 'electron';
import { EventEmitter } from 'node:events';
import type { RemoteInfo } from 'node:dgram';
import { isIPv4 } from 'node:net';

import BonjourService from 'bonjour-service';
import debugFactory from 'debug';

import { getBonjourInterfaces, selectBonjourAddressRecords } from './bonjourInterface';
import { updateAdvertisementTxt } from './bonjourAdvertisement';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:bonjour`);

export type ServiceOptions = {
  name: string;
  host?: string;
  port: number;
  type: string;
  subtypes?: string[];
  protocol?: 'tcp' | 'udp';
  txt?: Record<string, string>;
  probe?: boolean;
  disabledIpv6?: boolean;
};

export type BrowserOptions = {
  type?: string;
  subtypes?: string[];
  protocol?: string;
  txt?: Record<string, string>;
};

export type RemoteService = {
  name: string;
  fqdn: string;
  host: string;
  port: number;
  type: string;
  protocol: string;
  subtypes: string[];
  txt: Record<string, string>;
  referer: RemoteInfo;
  rawTxt: Buffer;
  addresses: string[];
};

type BonjourTransportOptions = Partial<BonjourService.ServiceConfig> & {
  interface?: string;
  bind?: string | false;
};

type Responder = {
  instance: BonjourService;
  address?: string;
};

type AdvertisementEvents = {
  up: [];
};

const restrictServiceAddress = (service: BonjourService.Service, address?: string): void => {
  if (!address) return;
  const records = service.records.bind(service);
  const restrictedService = service;
  restrictedService.records = () => selectBonjourAddressRecords(records(), address);
};

class CombinedAdvertisement extends EventEmitter<AdvertisementEvents> {
  readonly #advertisements = new Map<Responder, BonjourService.Service>();
  readonly #options: ServiceOptions;
  #announced = false;

  constructor(options: ServiceOptions) {
    super();
    this.#options = { ...options };
    this.start();
  }

  readonly #refresh = (active: Responder[]): void => {
    for (const [responder, advertisement] of this.#advertisements) {
      if (active.includes(responder)) continue;
      this.#advertisements.delete(responder);
      advertisement.stop();
    }
    const options = this.#options;
    for (const responder of active) {
      if (this.#advertisements.has(responder)) continue;
      const { instance, address } = responder;
      const advertisement = instance.publish({
        // Without probing, the registry snapshots records synchronously on start.
        autoStart: false,
        name: options.name,
        host: options.host,
        type: options.type,
        port: options.port,
        protocol: options.protocol,
        subtypes: options.subtypes,
        txt: options.txt,
        probe: address ? false : options.probe,
        disableIPv6: address ? true : options.disabledIpv6,
      });
      restrictServiceAddress(advertisement, address);
      this.#advertisements.set(responder, advertisement);
      advertisement.on('up', () => {
        if (this.#announced || this.#advertisements.get(responder) !== advertisement) return;
        this.#announced = true;
        this.emit('up');
      });
      advertisement.start();
    }
  };

  start(): void {
    subscribe(this.#refresh);
  }

  stop(callback?: () => void): void {
    subscriptions.delete(this.#refresh);
    const advertisements = [...this.#advertisements.values()];
    this.#advertisements.clear();
    let remaining = advertisements.length;
    if (!remaining) callback?.();
    advertisements.forEach(advertisement => {
      advertisement.stop(() => {
        remaining -= 1;
        if (!remaining) callback?.();
      });
    });
  }

  destroy(): void {
    this.stop();
    this.removeAllListeners();
  }

  updateTxt(txt: Record<string, string>): void {
    this.#options.txt = txt;
    this.#advertisements.forEach((advertisement, responder) =>
      updateAdvertisementTxt(
        advertisement,
        txt,
        // A role or interface change can withdraw this publication mid-restart.
        () => this.#advertisements.get(responder) === advertisement,
      ),
    );
  }
}

type BrowserEvents = {
  up: [service: RemoteService];
  down: [service: RemoteService];
  update: [service: RemoteService];
};

const normalizeRemoteService = (service: BonjourService.Service): RemoteService | undefined => {
  if (!service.referer) return undefined;
  return {
    name: service.name,
    fqdn: service.fqdn,
    host: service.host,
    port: service.port,
    type: service.type,
    protocol: service.protocol,
    subtypes: service.subtypes ?? [],
    txt: service.txt ?? {},
    referer: service.referer,
    rawTxt: Buffer.alloc(0),
    addresses: service.addresses ?? [],
  };
};

type ServiceSources = Map<BonjourService.Browser, RemoteService>;

class CombinedBrowser extends EventEmitter<BrowserEvents> {
  readonly #browsers = new Map<Responder, BonjourService.Browser>();
  readonly #options: BrowserOptions;
  // Each name has its own arrival order. A newer TXT/SRV on one interface must
  // win without changing the order for other services on the same interfaces.
  readonly #sources = new Map<string, ServiceSources>();

  constructor(options: BrowserOptions) {
    super();
    this.#options = options;
    this.start();
  }

  readonly #refresh = (active: Responder[]): void => {
    const removed = new Set<BonjourService.Browser>();
    for (const [responder, browser] of this.#browsers) {
      if (active.includes(responder)) continue;
      this.#browsers.delete(responder);
      removed.add(browser);
      browser.stop();
    }
    const options = this.#options;
    for (const responder of active) {
      if (this.#browsers.has(responder)) continue;
      const { instance } = responder;
      const browser = instance.find({
        type: options.type ?? 'services',
        protocol: options.protocol as 'tcp' | 'udp' | undefined,
        subtypes: options.subtypes,
        txt: options.txt,
      });
      this.#browsers.set(responder, browser);
      browser.on('up', service => this.#remember(browser, service, 'up'));
      browser.on('txt-update', service => this.#remember(browser, service, 'update'));
      browser.on('srv-update', service => this.#remember(browser, service, 'update'));
      browser.on('down', service => this.#forget(browser, service));
    }
    if (!removed.size) return;
    // Invalidate all detached interfaces before a synchronous election reads services.
    const previous: RemoteService[] = [];
    for (const [name, sources] of this.#sources) {
      if (![...sources.keys()].some(browser => removed.has(browser))) continue;
      previous.push(this.#current(sources));
      removed.forEach(browser => sources.delete(browser));
      if (!sources.size) this.#sources.delete(name);
    }
    previous.forEach(service => this.#notifyRemoval(service));
  };

  get services(): RemoteService[] {
    return Array.from(this.#sources.values(), sources => this.#current(sources));
  }

  #current(sources: ServiceSources): RemoteService {
    const announcements = [...sources.values()];
    const latest = announcements.pop()!;
    if (
      !announcements.length ||
      this.#options.type !== 'novastar' ||
      !latest.txt.identifier ||
      latest.txt.role === 'candidate'
    )
      return latest;

    // Keep election data from the newest announcement. Only A records from
    // matching live publications can provide additional routes to that master.
    const addresses = new Set(latest.addresses.filter(isIPv4));
    const initialSize = addresses.size;
    for (const other of announcements) {
      if (
        other.host === latest.host &&
        other.port === latest.port &&
        other.txt.identifier === latest.txt.identifier &&
        other.txt.version === latest.txt.version &&
        other.txt.role === latest.txt.role
      )
        other.addresses.filter(isIPv4).forEach(address => addresses.add(address));
    }
    return addresses.size === initialSize ? latest : { ...latest, addresses: [...addresses] };
  }

  start(): void {
    subscribe(this.#refresh);
  }

  stop(): void {
    subscriptions.delete(this.#refresh);
    this.#sources.clear();
    this.#browsers.forEach(browser => browser.stop());
    this.#browsers.clear();
  }

  update(): void {
    if (!subscriptions.has(this.#refresh)) return;
    getResponders();
    this.#browsers.forEach(browser => {
      browser.expire();
      browser.update();
    });
  }

  #remember(
    browser: BonjourService.Browser,
    discovered: BonjourService.Service,
    event: 'up' | 'update',
  ): void {
    const service = normalizeRemoteService(discovered);
    if (!service || ![...this.#browsers.values()].includes(browser)) return;
    const sources =
      this.#sources.get(service.fqdn) ?? new Map<BonjourService.Browser, RemoteService>();
    const wasKnown = sources.size > 0;
    sources.delete(browser);
    sources.set(browser, service);
    this.#sources.set(service.fqdn, sources);
    this.emit(wasKnown ? 'update' : event, this.#current(sources));
  }

  #forget(browser: BonjourService.Browser, { fqdn }: BonjourService.Service): void {
    const sources = this.#sources.get(fqdn);
    if (!sources?.has(browser)) return;
    const previous = this.#current(sources);
    sources.delete(browser);
    if (!sources.size) this.#sources.delete(fqdn);
    this.#notifyRemoval(previous);
  }

  #notifyRemoval(previous: RemoteService): void {
    const sources = this.#sources.get(previous.fqdn);
    if (!sources) this.emit('down', previous);
    else {
      const current = this.#current(sources);
      if (current !== previous) this.emit('update', current);
    }
  }
}

function createResponder(address?: string): Responder {
  const options: BonjourTransportOptions = address ? { interface: address, bind: '0.0.0.0' } : {};
  const instance = new BonjourService(options, (error: Error) =>
    debug(`mDNS error on ${address ?? 'default'}: ${error.message}`),
  );
  return { instance, address };
}

type Refresh = (active: Responder[]) => void;
const subscriptions = new Set<Refresh>();
let responders: Responder[] = [];
let destroyed = false;

function subscribe(refresh: Refresh): void {
  if (destroyed || subscriptions.has(refresh)) return;
  const active = getResponders();
  subscriptions.add(refresh);
  refresh(active);
}

// Discovery, browsers and advertisements share exactly one socket per active
// address. Platforms without per-address sockets use the default responder.
function getResponders(): Responder[] {
  if (destroyed) return [];
  const interfaces = getBonjourInterfaces();
  const addresses = interfaces.length ? interfaces : [undefined];
  const next = addresses.map(
    address =>
      responders.find(responder => responder.address === address) ?? createResponder(address),
  );
  const previous = responders;
  if (next.length === previous.length && next.every(r => previous.includes(r))) return previous;
  responders = next;
  subscriptions.forEach(refresh => refresh(next));
  for (const responder of previous) {
    if (!next.includes(responder)) responder.instance.destroy();
  }
  return next;
}

const bonjour = {
  getDiscoveryTransports: () => getResponders().map(responder => responder.instance.mdns),
  publish: (options: ServiceOptions) => new CombinedAdvertisement(options),
  find: (options: BrowserOptions) => new CombinedBrowser(options),
  destroy: (callback?: () => void) => {
    destroyed = true;
    const all = responders;
    responders = [];
    subscriptions.forEach(refresh => refresh([]));
    subscriptions.clear();
    let remaining = all.length;
    if (!remaining) callback?.();
    all.forEach(({ instance }) => {
      instance.destroy(() => {
        remaining -= 1;
        if (remaining === 0) callback?.();
      });
    });
  },
};

app.once('will-quit', () => bonjour.destroy());

export default bonjour;
