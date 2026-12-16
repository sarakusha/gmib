import type { RemoteInfo } from 'node:dgram';
import type { QueryOutgoingPacket, ResponsePacket } from 'multicast-dns';

export interface NibusEndpoint {
  fqdn: string;
  name: string;
  host: string;
  port: number;
  txt: Record<string, string>;
  addresses: string[];
  referer: { address: string };
}

const service = '_nibus._tcp.local';
const normalize = (name: string) => name.replace(/\.$/, '').toLowerCase();

interface Instance {
  ptr?: { name: string; expires: number };
  srv?: { host: string; port: number; sender: string; expires: number; resolved?: boolean };
  txt?: { values: Record<string, string>; expires: number };
}

function decodeTxt(data: unknown[]): Record<string, string> {
  const values = new Map<string, string>();
  for (const entry of data) {
    const text = String(entry);
    const index = text.indexOf('=');
    if (index > 0) values.set(text.slice(0, index).toLowerCase(), text.slice(index + 1));
  }
  return Object.fromEntries(values);
}

// Keep records per interface. A DHCP change can arrive as a lone A record,
// without a new PTR, SRV or TXT announcement for the service instance.
export class NibusRecords {
  private readonly instances = new Map<string, Instance>();
  private readonly hosts = new Map<string, Map<string, number>>();

  receive(packet: ResponsePacket, sender: RemoteInfo): ReadonlySet<string> {
    const now = Date.now();
    const replaced = new Set<string>();
    const announced = new Set<string>();
    for (const rr of [...packet.answers, ...packet.additionals]) {
      if (rr.type === 'OPT') continue;
      const name = normalize(rr.name);
      const expires = now + (rr.ttl ?? 0) * 1000;
      if (rr.type === 'A' && name.endsWith('.local')) {
        const addresses = this.hosts.get(name) ?? new Map<string, number>();
        if (rr.ttl) {
          if (!replaced.has(name)) addresses.clear();
          replaced.add(name);
          addresses.set(rr.data, expires);
        } else {
          addresses.delete(rr.data);
        }
        this.hosts.set(name, addresses);
        continue;
      }
      const ptr = rr.type === 'PTR' && name === service;
      const key = ptr ? normalize(rr.data) : name;
      if (!key.endsWith(`.${service}`)) continue;
      const instance = this.instances.get(key) ?? {};
      if (ptr) {
        if (!rr.ttl) {
          this.instances.delete(key);
          continue;
        }
        instance.ptr = { name: rr.data.replace(/\.$/, '').slice(0, -service.length - 1), expires };
      } else if (rr.type === 'SRV') {
        instance.srv = {
          host: rr.data.target,
          port: rr.data.port,
          sender: sender.address,
          resolved:
            instance.srv?.resolved && normalize(instance.srv.host) === normalize(rr.data.target),
          expires,
        };
      } else if (rr.type === 'TXT') {
        instance.txt = { values: decodeTxt(Array.isArray(rr.data) ? rr.data : [rr.data]), expires };
      } else continue;
      this.instances.set(key, instance);
      if (expires > now) announced.add(key);
    }
    return announced;
  }

  snapshot(questions?: QueryOutgoingPacket['questions']): NibusEndpoint[] {
    const now = Date.now();
    const services: NibusEndpoint[] = [];
    questions?.push({ name: service, type: 'PTR' });
    for (const addresses of this.hosts.values()) {
      addresses.forEach((expires, ip) => {
        if (expires <= now) addresses.delete(ip);
      });
    }
    for (const [fqdn, instance] of this.instances) {
      for (const key of ['ptr', 'srv', 'txt'] as const) {
        if ((instance[key]?.expires ?? 0) <= now) delete instance[key];
      }
      const { ptr, srv, txt } = instance;
      if (!ptr && !srv && !txt) this.instances.delete(fqdn);
      if (!ptr) continue;
      if (!srv) questions?.push({ name: fqdn, type: 'SRV' });
      if (!txt) questions?.push({ name: fqdn, type: 'TXT' });
      if (!srv) continue;
      const records = this.hosts.get(normalize(srv.host));
      const addresses = [...(records?.keys() ?? [])];
      // Some senders omit A. Never fall back to a stale sender after expiry or goodbye.
      if (records) srv.resolved = true;
      if (!addresses.length) questions?.push({ name: srv.host, type: 'A' });
      if (!txt || (!addresses.length && srv.resolved)) continue;
      const address = addresses.includes(srv.sender) ? srv.sender : (addresses[0] ?? srv.sender);
      services.push({
        fqdn,
        name: ptr.name,
        host: srv.host,
        port: srv.port,
        txt: txt.values,
        addresses,
        referer: { address },
      });
    }
    for (const [host, addresses] of this.hosts) {
      if (!addresses.size) this.hosts.delete(host);
    }
    return services;
  }
}
