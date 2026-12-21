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
import { MAC_LENGTH } from './ethernet';

// RFC 2131 §§3.1, 4.4.1. Point-to-point USB only. Never apply gateway, DNS
// or other DHCP options to the host. The server is the sole discovery target.
const COOKIE = 0x63825363;
const BOOTREQUEST = 1;
const BOOTREPLY = 2;
const BROADCAST_FLAG = 0x8000;
const ETHERNET = 1;
const IPV4_BYTES = 4;
const REQUEST_BYTES = 300;
const SERVER_PORT = 67;
const CLIENT_PORT = 68;
const MIN_LEASE_SECONDS = 10;
const MAX_PREFIX_LENGTH = 30; // Require a subnet with room for both peers and a broadcast address.

// RFC 2132 §§3, 9. Message types are values of option 53.
const Option = {
  Pad: 0,
  SubnetMask: 1,
  RequestedIP: 50,
  LeaseTime: 51,
  MessageType: 53,
  ServerIdentifier: 54,
  ParameterRequestList: 55,
  End: 255,
} as const;
const MessageType = {
  Discover: 1,
  Offer: 2,
  Request: 3,
  Ack: 5,
} as const;

const option = (code: number, ...data: number[]) => [code, data.length, ...data];
export const newDhcpXid = () => randomInt(2 ** 32);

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
  .Buffer('ciaddr', IPV4_BYTES)
  .Buffer('yiaddr', IPV4_BYTES)
  .Buffer('siaddr', IPV4_BYTES)
  .Buffer('giaddr', IPV4_BYTES)
  .Buffer('chaddr', 16)
  .Buffer('sname', 64)
  .Buffer('file', 128)
  .UInt32BE('cookie')
  .Buffer('options')
  .compile();

export function dhcpRequest(mac: MacAddress, xid: number, offer?: Offer, rebind = false) {
  const request = new DhcpMessage(REQUEST_BYTES);
  request.op = BOOTREQUEST;
  request.htype = ETHERNET;
  request.hlen = MAC_LENGTH;
  request.xid = xid;
  // RFC 2131 §4.4.5. Rebind with ciaddr and omit the requested IP and server ID.
  if (offer && rebind) request.ciaddr.set(serializeIPv4Address(offer.address));
  else request.flags = BROADCAST_FLAG;
  request.chaddr.set(serializeMacAddress(mac));
  request.cookie = COOKIE;
  const requested =
    offer && !rebind
      ? [
          ...option(Option.RequestedIP, ...serializeIPv4Address(offer.address)),
          ...option(Option.ServerIdentifier, ...serializeIPv4Address(offer.server)),
        ]
      : [];
  request.options.set([
    ...option(Option.MessageType, offer ? MessageType.Request : MessageType.Discover),
    ...requested,
    ...option(Option.ParameterRequestList, Option.SubnetMask, Option.LeaseTime),
    Option.End,
  ]);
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
      payload: {
        sourcePort: CLIENT_PORT,
        destinationPort: SERVER_PORT,
        payload: DhcpMessage.raw(request),
      },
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
  if (udp.sourcePort !== SERVER_PORT || udp.destinationPort !== CLIENT_PORT) return undefined;
  if (udp.payload.length < DhcpMessage.baseSize) return undefined;
  const reply = new DhcpMessage(Buffer.from(udp.payload));
  if (
    reply.op !== BOOTREPLY ||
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
    if (tag === Option.End) break;
    if (tag === Option.Pad) continue;
    const length = data[i++];
    if (!length || i + length > data.length) return undefined;
    options.set(tag, data.subarray(i, i + length));
    i += length;
  }
  const identifier = options.get(Option.ServerIdentifier);
  const mask = options.get(Option.SubnetMask);
  const lease = options.get(Option.LeaseTime);
  const expectedType = offer ? MessageType.Ack : MessageType.Offer;
  if (
    options.get(Option.MessageType)?.[0] !== expectedType ||
    identifier?.length !== IPV4_BYTES ||
    mask?.length !== IPV4_BYTES ||
    lease?.length !== Uint32Array.BYTES_PER_ELEMENT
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
    prefix > MAX_PREFIX_LENGTH ||
    seconds < MIN_LEASE_SECONDS ||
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
  const xid = newDhcpXid();
  const offer = await exchange(dhcpRequest(mac, xid), frame => parseLease(frame, mac, xid));
  return exchange(dhcpRequest(mac, xid, offer), frame => parseLease(frame, mac, xid, offer));
}
