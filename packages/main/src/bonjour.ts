import { app } from 'electron';
import { EventEmitter } from 'node:events';
import type { RemoteInfo } from 'node:dgram';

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
  readonly #advertisements: BonjourService.Service[];
  #announced = false;
  #generation = 0;

  constructor(responders: Responder[], options: ServiceOptions) {
    super();
    this.#advertisements = responders.map(({ instance, address }) => {
      const advertisement = instance.publish({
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
      advertisement.on('up', () => {
        if (this.#announced) return;
        this.#announced = true;
        this.emit('up');
      });
      return advertisement;
    });
  }

  start(): void {
    this.#generation += 1;
    this.#advertisements.forEach(advertisement => {
      advertisement.start();
    });
  }

  stop(callback?: () => void): void {
    this.#generation += 1;
    let remaining = this.#advertisements.length;
    if (remaining === 0) {
      callback?.();
      return;
    }
    this.#advertisements.forEach(advertisement => {
      advertisement.stop(() => {
        remaining -= 1;
        if (remaining === 0) callback?.();
      });
    });
  }

  destroy(): void {
    this.stop();
    this.removeAllListeners();
  }

  updateTxt(txt: Record<string, string>): void {
    // A role change can explicitly stop the service while TXT is being republished.
    const generation = this.#generation;
    this.#advertisements.forEach(advertisement =>
      updateAdvertisementTxt(advertisement, txt, () => generation === this.#generation),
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

class CombinedBrowser extends EventEmitter<BrowserEvents> {
  readonly #browsers: BonjourService.Browser[];
  readonly #servicesByBrowser = new Map<BonjourService.Browser, Map<string, RemoteService>>();

  constructor(responders: Responder[], options: BrowserOptions) {
    super();
    this.#browsers = responders.map(({ instance }) => {
      const browser = instance.find({
        type: options.type ?? 'services',
        protocol: options.protocol as 'tcp' | 'udp' | undefined,
        subtypes: options.subtypes,
        txt: options.txt,
      });
      this.#servicesByBrowser.set(browser, new Map());
      browser.on('up', service => this.#remember(browser, service, 'up'));
      browser.on('txt-update', service => this.#remember(browser, service, 'update'));
      browser.on('srv-update', service => this.#remember(browser, service, 'update'));
      browser.on('down', service => this.#forget(browser, service));
      return browser;
    });
  }

  get services(): RemoteService[] {
    const services = new Map<string, RemoteService>();
    this.#servicesByBrowser.forEach(byName => {
      byName.forEach((service, fqdn) => services.set(fqdn, service));
    });
    return [...services.values()];
  }

  start(): void {
    this.#browsers.forEach(browser => browser.start());
  }

  stop(): void {
    this.#browsers.forEach(browser => browser.stop());
    this.#servicesByBrowser.clear();
  }

  update(): void {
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
    if (!service) return;
    const wasKnown = this.services.some(current => current.fqdn === service.fqdn);
    this.#servicesByBrowser.get(browser)?.set(service.fqdn, service);
    this.emit(wasKnown ? 'update' : event, service);
  }

  #forget(browser: BonjourService.Browser, discovered: BonjourService.Service): void {
    const service = normalizeRemoteService(discovered);
    if (!service) return;
    this.#servicesByBrowser.get(browser)?.delete(service.fqdn);
    const replacement = this.services.find(current => current.fqdn === service.fqdn);
    this.emit(replacement ? 'update' : 'down', replacement ?? service);
  }
}

function createResponder(address?: string): Responder {
  const options: BonjourTransportOptions = address ? { interface: address, bind: '0.0.0.0' } : {};
  const instance = new BonjourService(options, (error: Error) =>
    debug(`mDNS error on ${address ?? 'default'}: ${error.message}`),
  );
  return { instance, address };
}

const interfaces = getBonjourInterfaces();
const responders = interfaces.length ? interfaces.map(createResponder) : [createResponder()];

// Reuse the publication sockets. Only networks joined after startup need a new socket.
const joined = new Map<string, Responder>();
function getDiscoveryTransports() {
  const active = getBonjourInterfaces();
  for (const [address, responder] of joined) {
    if (!active.includes(address)) {
      responder.instance.destroy();
      joined.delete(address);
    }
  }
  if (!active.length) return responders.filter(r => !r.address).map(r => r.instance.mdns);
  return active.map(address => {
    let responder = responders.find(r => r.address === address) ?? joined.get(address);
    if (!responder) {
      responder = createResponder(address);
      joined.set(address, responder);
    }
    return responder.instance.mdns;
  });
}

const bonjour = {
  getDiscoveryTransports,
  publish: (options: ServiceOptions) => new CombinedAdvertisement(responders, options),
  find: (options: BrowserOptions) => new CombinedBrowser(responders, options),
  destroy: (callback?: () => void) => {
    const all = [...responders, ...joined.values()];
    joined.clear();
    let remaining = all.length;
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
