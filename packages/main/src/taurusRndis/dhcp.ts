import { randomInt } from 'node:crypto';
import {
  type IPv4Address,
  type MacAddress,
  parseEthernetFrame,
  parseIPv4Address,
  serializeEthernetFrame,
  serializeIPv4Address,
  serializeMacAddress,
} from '@tcpip/wire';

// RFC 2131 §§3.1, 4.4.1. Point-to-point USB only. Never apply gateway, DNS
// or other DHCP options to the host. The server is the sole discovery target.
const COOKIE = 0x63825363;
type Offer = { address: IPv4Address; server: IPv4Address };

export function dhcpRequest(mac: MacAddress, xid: number, offer?: Offer, rebind = false) {
  const payload = Buffer.alloc(300);
  payload.set([1, 1, 6]); // BOOTREQUEST, Ethernet
  payload.writeUInt32BE(xid, 4);
  // A rebinding DHCPREQUEST carries ciaddr and omits options 50 and 54 (RFC 2131 §4.4.5).
  if (offer && rebind) payload.set(serializeIPv4Address(offer.address), 12);
  else payload.writeUInt16BE(0x8000, 10); // broadcast before we have an IP
  payload.set(serializeMacAddress(mac), 28);
  payload.writeUInt32BE(COOKIE, 236);
  const requested =
    offer && !rebind
      ? [
          50,
          4,
          ...serializeIPv4Address(offer.address),
          54,
          4,
          ...serializeIPv4Address(offer.server),
        ]
      : [];
  payload.set([53, 1, offer ? 3 : 1, ...requested, 55, 2, 1, 51, 255], 240);
  return serializeEthernetFrame({
    sourceMac: mac,
    destinationMac: 'ff:ff:ff:ff:ff:ff',
    type: 'ipv4',
    payload: {
      version: 4,
      dscp: 0,
      ecn: 0,
      identification: 0,
      flags: 0,
      fragmentOffset: 0,
      ttl: 64,
      sourceIP: offer && rebind ? offer.address : '0.0.0.0',
      destinationIP: '255.255.255.255',
      protocol: 'udp',
      payload: { sourcePort: 68, destinationPort: 67, payload },
    },
  });
}

export function parseLease(frame: Buffer, mac: MacAddress, xid: number, offer?: Offer) {
  let packet;
  try {
    packet = parseEthernetFrame(frame);
  } catch {
    return undefined;
  }
  if (packet.type !== 'ipv4' || packet.payload.protocol !== 'udp') return undefined;
  const udp = packet.payload.payload;
  if (udp.sourcePort !== 67 || udp.destinationPort !== 68) return undefined;
  const data = Buffer.from(udp.payload);
  if (
    data.length < 240 ||
    data[0] !== 2 ||
    data[1] !== 1 ||
    data[2] !== 6 ||
    data.readUInt32BE(4) !== xid ||
    !data.subarray(28, 34).equals(serializeMacAddress(mac)) ||
    data.readUInt32BE(236) !== COOKIE
  )
    return undefined;
  const options = new Map<number, Buffer>();
  for (let i = 240; i < data.length;) {
    const tag = data[i++];
    if (tag === 255) break;
    if (!tag) continue;
    const length = data[i++];
    if (!length || i + length > data.length) return undefined;
    options.set(tag, data.subarray(i, i + length));
    i += length;
  }
  const identifier = options.get(54);
  const mask = options.get(1);
  const lease = options.get(51);
  if (
    options.get(53)?.[0] !== (offer ? 5 : 2) ||
    identifier?.length !== 4 ||
    mask?.length !== 4 ||
    lease?.length !== 4
  )
    return undefined;
  const address = parseIPv4Address(data.subarray(16, 20));
  const server = parseIPv4Address(identifier);
  const hostBits = ~mask.readUInt32BE() >>> 0;
  const prefix = 32 - Math.log2(hostBits + 1);
  const seconds = lease.readUInt32BE();
  if (
    !Number.isInteger(prefix) ||
    prefix < 1 ||
    prefix > 30 ||
    seconds < 10 ||
    address === server ||
    server !== packet.payload.sourceIP ||
    ((data.readUInt32BE(16) ^ identifier.readUInt32BE()) & mask.readUInt32BE()) !== 0 ||
    (offer && (address !== offer.address || server !== offer.server))
  )
    return undefined;
  return { address, server, prefix, seconds };
}

export async function acquireLease(
  mac: MacAddress,
  exchange: (
    request: Uint8Array,
    parse: (frame: Buffer) => ReturnType<typeof parseLease>,
  ) => Promise<NonNullable<ReturnType<typeof parseLease>>>,
) {
  const xid = randomInt(0x100000000);
  const offer = await exchange(dhcpRequest(mac, xid), frame => parseLease(frame, mac, xid));
  return exchange(dhcpRequest(mac, xid, offer), frame => parseLease(frame, mac, xid, offer));
}
