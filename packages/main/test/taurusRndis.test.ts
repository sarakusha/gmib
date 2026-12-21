import { parseEthernetFrame, serializeEthernetFrame } from '@tcpip/wire';
import { describe, expect, it } from 'vitest';

import { macTaurusSerial } from '../src/localNovastarTransport';
import { dhcpRequest, parseLease } from '../src/taurusRndis/dhcp';
import { isResponseAvailable, readFrames, wrapFrame } from '../src/taurusRndis/rndis';

it('requires a valid explicit USB serial on macOS only', () => {
  expect(macTaurusSerial('darwin', 'T123')).toBe('T123');
  for (const serial of ['', '*', '123', 'taurus:T123', ' T123'])
    expect(macTaurusSerial('darwin', serial)).toBeUndefined();
  expect(macTaurusSerial('linux', 'T123')).toBeUndefined();
  expect(macTaurusSerial('win32', 'T123')).toBeUndefined();
});

describe('RNDIS framing', () => {
  it('requires a complete response-available notification word', () => {
    expect(isResponseAvailable()).toBe(false);
    expect(isResponseAvailable(Buffer.of(1, 0, 0))).toBe(false);
    expect(isResponseAvailable(Buffer.of(1, 1, 0, 0))).toBe(false);
    expect(isResponseAvailable(Buffer.of(1, 0, 0, 0))).toBe(true);
  });
  it('keeps USB padding outside MessageLength and zeroes the unused fields', () => {
    const frame = Buffer.alloc(20, 0xab);
    expect(wrapFrame(frame, 64)).toEqual(
      Buffer.concat([
        Buffer.from('01000000400000002400000014000000', 'hex'),
        Buffer.alloc(28),
        frame,
        Buffer.of(0),
      ]),
    );
  });
  it('uses the relative DataOffset and skips padding before the next message', () => {
    const frame = Buffer.alloc(14, 0xab);
    const message = Buffer.concat([
      Buffer.from('0100000040000000280000000e000000', 'hex'),
      Buffer.alloc(32),
      frame,
      Buffer.alloc(2),
    ]);
    expect([...readFrames(Buffer.concat([message, message]))]).toEqual([frame, frame]);
  });
  it('unpacks aggregated Ethernet frames and USB padding', () => {
    const a = Buffer.alloc(60, 1);
    const b = Buffer.alloc(512 - 44, 2);
    const padded = wrapFrame(b, 512);
    expect(padded.length).toBe(513);
    expect([...readFrames(Buffer.concat([wrapFrame(a, 512), padded]))]).toEqual([a, b]);
  });
  it('discards truncated frames and offsets outside the current message', () => {
    for (const [offset, value] of [
      [0, 2],
      [4, 0],
      [4, 9000],
      [8, 0],
      [8, 0xffffffff],
      [12, 9999],
      [12, 2],
    ]) {
      const bad = wrapFrame(Buffer.alloc(100), 512);
      bad.writeUInt32LE(value, offset);
      const before = Buffer.from(bad);
      expect([...readFrames(bad)]).toEqual([]);
      expect(bad).toEqual(before);
    }
  });
});

const mac = '02:00:00:00:00:01';
const xid = 123;
const offer = { server: '192.0.2.1', address: '192.0.2.42' } as const;

// Keep the wire values independent of the DHCP implementation.
const OPTIONS_OFFSET = 240;
const DHCP_OFFER = 2;
const DHCP_ACK = 5;

function dhcpReply(kind: number, mask = [255, 255, 255, 0], edit?: (bytes: Buffer) => Buffer) {
  const request = parseEthernetFrame(dhcpRequest(mac, xid));
  if (request.type !== 'ipv4' || request.payload.protocol !== 'udp')
    throw new Error('Malformed DHCP request');
  const payload = Buffer.from(request.payload.payload.payload);
  payload[0] = 2;
  payload.set([192, 0, 2, 42], 16);
  payload.set(
    [53, 1, kind, 54, 4, 192, 0, 2, 1, 1, 4, ...mask, 51, 4, 0, 0, 14, 16, 255],
    OPTIONS_OFFSET,
  );
  return Buffer.from(
    serializeEthernetFrame({
      ...request,
      sourceMac: '02:00:00:00:00:02',
      type: 'ipv4',
      payload: {
        ...request.payload,
        sourceIP: offer.server,
        payload: { sourcePort: 67, destinationPort: 68, payload: edit?.(payload) ?? payload },
      },
    }),
  );
}

describe('private Taurus DHCP', () => {
  it('encodes the BOOTP header and options in network order for each request', () => {
    for (const [requested, rebind, options] of [
      [undefined, false, '35010137020133ff'],
      [offer, false, '3501033204c000022a3604c000020137020133ff'],
      [offer, true, '35010337020133ff'],
    ] as const) {
      const packet = parseEthernetFrame(dhcpRequest(mac, 0xfedcba98, requested, rebind));
      if (packet.type !== 'ipv4' || packet.payload.protocol !== 'udp')
        throw new Error('Expected UDP');
      expect(packet.payload.payload).toMatchObject({ sourcePort: 68, destinationPort: 67 });
      const expected = Buffer.alloc(300);
      expected.write('01010600fedcba980000' + (rebind ? '0000c000022a' : '800000000000'), 0, 'hex');
      expected.write('020000000001', 28, 'hex');
      expected.write('63825363' + options, 236, 'hex');
      expect(Buffer.from(packet.payload.payload.payload)).toEqual(expected);
    }
  });
  it('rejects short headers, invalid fixed fields and truncated DHCP options', () => {
    for (const offset of [0, 1, 2, 236]) {
      const reply = dhcpReply(DHCP_OFFER, undefined, bytes => {
        bytes[offset] = 0;
        return bytes;
      });
      expect(parseLease(reply, mac, xid)).toBeUndefined();
    }
    for (const size of [239, 240, 241, 247]) {
      const truncated = dhcpReply(DHCP_OFFER, undefined, bytes => bytes.subarray(0, size));
      expect(parseLease(truncated, mac, xid)).toBeUndefined();
    }
  });
  it('skips DHCP padding and ignores options after the end marker', () => {
    const reply = dhcpReply(DHCP_OFFER, undefined, bytes => {
      const options = bytes.subarray(OPTIONS_OFFSET);
      options.copyWithin(1, 0);
      options[0] = 0; // PAD has no length byte.
      const trailingType = [53, 1, DHCP_ACK];
      options.set(trailingType, options.length - trailingType.length);
      return bytes;
    });
    expect(parseLease(reply, mac, xid)).toEqual({ ...offer, seconds: 3600, prefix: 24 });
  });
  it('requires a matching offer and acknowledgement', () => {
    const lease = { ...offer, seconds: 3600, prefix: 24 };
    expect(parseLease(dhcpReply(DHCP_OFFER), mac, xid)).toEqual(lease);
    expect(parseLease(dhcpReply(DHCP_ACK), mac, xid, offer)).toEqual(lease);
    expect(parseLease(dhcpReply(DHCP_OFFER), mac, xid, offer)).toBeUndefined();
    expect(
      parseLease(dhcpReply(DHCP_ACK), mac, xid, { ...offer, address: '192.0.2.50' }),
    ).toBeUndefined();
  });
  it('ignores unrelated traffic and invalid masks', () => {
    expect(parseLease(dhcpReply(DHCP_OFFER), mac, xid + 1)).toBeUndefined();
    expect(parseLease(dhcpReply(DHCP_OFFER), '02:00:00:00:00:03', xid)).toBeUndefined();
    expect(parseLease(dhcpReply(DHCP_OFFER, [255, 0, 255, 0]), mac, xid)).toBeUndefined();
    expect(parseLease(Buffer.alloc(12), mac, xid)).toBeUndefined();
  });
  it('rebinds with ciaddr and no server or requested address option', () => {
    const packet = parseEthernetFrame(dhcpRequest(mac, xid, offer, true));
    if (packet.type !== 'ipv4' || packet.payload.protocol !== 'udp')
      throw new Error('Invalid rebind packet');
    expect(packet.payload.sourceIP).toBe(offer.address);
    const data = packet.payload.payload.payload;
    expect([...data.slice(12, 16)]).toEqual([192, 0, 2, 42]);
    const options = [53, 1, 3, 55, 2, 1, 51, 255];
    expect([...data.slice(OPTIONS_OFFSET, OPTIONS_OFFSET + options.length)]).toEqual(options);
  });
});
