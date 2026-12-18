import { parseEthernetFrame, serializeEthernetFrame } from '@tcpip/wire';
import { describe, expect, it } from 'vitest';

import { macTaurusSerial } from '../src/localNovastarTransport';
import { dhcpRequest, parseLease } from '../src/taurusRndis/dhcp';
import { readFrames, wrapFrame } from '../src/taurusRndis/usb';

it('requires a valid explicit USB serial on macOS only', () => {
  expect(macTaurusSerial('darwin', 'T123')).toBe('T123');
  for (const serial of ['', '*', '123', 'taurus:T123', ' T123'])
    expect(macTaurusSerial('darwin', serial)).toBeUndefined();
  expect(macTaurusSerial('linux', 'T123')).toBeUndefined();
  expect(macTaurusSerial('win32', 'T123')).toBeUndefined();
});

describe('RNDIS framing', () => {
  it('unpacks aggregated Ethernet frames and USB padding', () => {
    const a = Buffer.alloc(60, 1);
    const b = Buffer.alloc(512 - 44, 2);
    const padded = wrapFrame(b, 512);
    expect(padded.length).toBe(513);
    expect([...readFrames(Buffer.concat([wrapFrame(a, 512), padded]))]).toEqual([a, b]);
  });
  it('discards truncated frames and offsets outside the current message', () => {
    for (const [offset, value] of [
      [4, 0],
      [4, 9000],
      [8, 0],
      [8, 0xffffffff],
      [12, 9999],
      [12, 2],
    ]) {
      const bad = wrapFrame(Buffer.alloc(100), 512);
      bad.writeUInt32LE(value, offset);
      expect([...readFrames(bad)]).toEqual([]);
    }
  });
});

const mac = '02:00:00:00:00:01';
const xid = 123;
const offer = { server: '192.0.2.1', address: '192.0.2.42' } as const;

function dhcpReply(kind: number, mask = [255, 255, 255, 0]) {
  const request = parseEthernetFrame(dhcpRequest(mac, xid));
  if (request.type !== 'ipv4' || request.payload.protocol !== 'udp')
    throw new Error('Malformed DHCP request');
  const payload = Buffer.from(request.payload.payload.payload);
  payload[0] = 2;
  payload.set([192, 0, 2, 42], 16);
  payload.set([53, 1, kind, 54, 4, 192, 0, 2, 1, 1, 4, ...mask, 51, 4, 0, 0, 14, 16, 255], 240);
  return Buffer.from(
    serializeEthernetFrame({
      ...request,
      sourceMac: '02:00:00:00:00:02',
      type: 'ipv4',
      payload: {
        ...request.payload,
        sourceIP: offer.server,
        payload: { sourcePort: 67, destinationPort: 68, payload },
      },
    }),
  );
}

describe('private Taurus DHCP', () => {
  it('requires a matching offer and acknowledgement', () => {
    const lease = { ...offer, seconds: 3600, prefix: 24 };
    expect(parseLease(dhcpReply(2), mac, xid)).toEqual(lease);
    expect(parseLease(dhcpReply(5), mac, xid, offer)).toEqual(lease);
    expect(parseLease(dhcpReply(2), mac, xid, offer)).toBeUndefined();
    expect(parseLease(dhcpReply(5), mac, xid, { ...offer, address: '192.0.2.50' })).toBeUndefined();
  });
  it('ignores unrelated traffic and invalid masks', () => {
    expect(parseLease(dhcpReply(2), mac, xid + 1)).toBeUndefined();
    expect(parseLease(dhcpReply(2), '02:00:00:00:00:03', xid)).toBeUndefined();
    expect(parseLease(dhcpReply(2, [255, 0, 255, 0]), mac, xid)).toBeUndefined();
    expect(parseLease(Buffer.alloc(12), mac, xid)).toBeUndefined();
  });
  it('rebinds with ciaddr and no server or requested address option', () => {
    const packet = parseEthernetFrame(dhcpRequest(mac, xid, offer, true));
    if (packet.type !== 'ipv4' || packet.payload.protocol !== 'udp')
      throw new Error('Invalid rebind packet');
    expect(packet.payload.sourceIP).toBe(offer.address);
    const data = packet.payload.payload.payload;
    expect([...data.slice(12, 16)]).toEqual([192, 0, 2, 42]);
    expect([...data.slice(240, 248)]).toEqual([53, 1, 3, 55, 2, 1, 51, 255]);
  });
});
