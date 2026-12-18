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
import { Struct } from 'typed-struct';

// RFC 2131 §§3.1, 4.4.1. Point-to-point USB only. Never apply gateway, DNS
// or other DHCP options to the host. The server is the sole discovery target.
const COOKIE = 0x63825363;
const ETHERNET = 1;
const MAC_LENGTH = 6;
type Offer = { address: IPv4Address; server: IPv4Address };

// RFC 2131 §2, figure 1. The options after the magic cookie are variable-length TLVs.
const DhcpMessage = new Struct('DhcpMessage')
  .UInt8('op')
  .UInt8('htype')
  .UInt8('hlen')
  .UInt8('hops')
  .UInt32BE('xid')
  .UInt16BE('secs')
  .UInt16BE('flags')
  .Buffer('ciaddr', 4)
  .Buffer('yiaddr', 4)
  .Buffer('siaddr', 4)
  .Buffer('giaddr', 4)
  .Buffer('chaddr', 16)
  .Buffer('sname', 64)
  .Buffer('file', 128)
  .UInt32BE('cookie')
  .Buffer('options')
  .compile();

export function dhcpRequest(mac: MacAddress, xid: number, offer?: Offer, rebind = false) {
  const request = new DhcpMessage(300);
  request.op = 1; // BOOTREQUEST
  request.htype = ETHERNET;
  request.hlen = MAC_LENGTH;
  request.xid = xid;
  // A rebinding DHCPREQUEST carries ciaddr and omits options 50 and 54 (RFC 2131 §4.4.5).
  if (offer && rebind) request.ciaddr.set(serializeIPv4Address(offer.address));
  else request.flags = 0x8000; // broadcast before we have an IP
  request.chaddr.set(serializeMacAddress(mac));
  request.cookie = COOKIE;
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
  request.options.set([53, 1, offer ? 3 : 1, ...requested, 55, 2, 1, 51, 255]);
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
      payload: { sourcePort: 68, destinationPort: 67, payload: DhcpMessage.raw(request) },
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
  if (udp.payload.length < DhcpMessage.baseSize) return undefined;
  const reply = new DhcpMessage(Buffer.from(udp.payload));
  if (
    reply.op !== 2 || // BOOTREPLY
    reply.htype !== ETHERNET ||
    reply.hlen !== MAC_LENGTH ||
    reply.xid !== xid ||
    !reply.chaddr.subarray(0, MAC_LENGTH).equals(serializeMacAddress(mac)) ||
    reply.cookie !== COOKIE
  )
    return undefined;
  const data = reply.options;
  const options = new Map<number, Buffer>();
  for (let i = 0; i < data.length;) {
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
  const address = parseIPv4Address(reply.yiaddr);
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
    ((reply.yiaddr.readUInt32BE() ^ identifier.readUInt32BE()) & mask.readUInt32BE()) !== 0 ||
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
