import { expect, it, vi } from 'vitest';

import { openTaurusUsb } from '../src/taurusRndis/usb';

// Keep the device side independent of the host's struct definitions.
const transfer = vi.hoisted(() => vi.fn());
vi.mock('usb', () => {
  const usb = {
    LIBUSB_CLASS_WIRELESS: 0xe0,
    LIBUSB_CLASS_DATA: 10,
    LIBUSB_TRANSFER_TYPE_BULK: 2,
    LIBUSB_TRANSFER_TYPE_INTERRUPT: 3,
    LIBUSB_REQUEST_TYPE_CLASS: 0x20,
    LIBUSB_RECIPIENT_INTERFACE: 1,
    LIBUSB_ENDPOINT_IN: 0x80,
    LIBUSB_ENDPOINT_OUT: 0,
  };
  class InEndpoint {
    direction = 'in';
    constructor(public transferType: number) {}
    transferAsync = async () => Buffer.of(1, 0, 0, 0, 0, 0, 0, 0);
  }
  class OutEndpoint {
    direction = 'out';
    transferType = 2;
  }
  const iface = { claim() {}, async releaseAsync() {} };
  const device = {
    deviceDescriptor: { idVendor: 0x2207, idProduct: 0x0013, iSerialNumber: 1 },
    interfaces: [
      {
        ...iface,
        interfaceNumber: 0,
        descriptor: { bInterfaceClass: 0xe0, bInterfaceSubClass: 1, bInterfaceProtocol: 3 },
        endpoints: [new InEndpoint(3)],
      },
      {
        ...iface,
        interfaceNumber: 1,
        descriptor: { bInterfaceClass: 10 },
        endpoints: [new InEndpoint(2), new OutEndpoint()],
      },
    ],
    open() {},
    close() {},
    getStringDescriptor: (_: number, done: (error: null, serial: string) => void) =>
      done(null, 'T123'),
    controlTransfer: transfer,
  };
  return { usb, InEndpoint, OutEndpoint, getDeviceList: () => [device] };
});

function emulateDevice(editQuery?: (reply: Buffer) => void) {
  const sent: Buffer[] = [];
  let stale = true;
  transfer.mockImplementation((requestType, code, value, index, data, done) => {
    expect([requestType, code, value, index]).toEqual(
      Buffer.isBuffer(data) ? [0x21, 0, 0, 0] : [0xa1, 1, 0, 0],
    );
    if (Buffer.isBuffer(data)) {
      sent.push(data);
      return done(null, data.length);
    }
    expect(data).toBe(1025);
    const request = sent.at(-1)!;
    const type = request.readUInt32LE();
    const reply = Buffer.alloc(type === 4 ? 34 : type === 2 ? 52 : 16);
    reply.writeUInt32LE(type + 0x80000000);
    reply.writeUInt32LE(reply.length, 4);
    reply.writeUInt32LE(request.readUInt32LE(8), 8);
    if (stale) {
      reply.writeUInt32LE(0, 8);
      stale = false;
    } else if (type === 4) {
      reply.writeUInt32LE(6, 16);
      reply.writeUInt32LE(20, 20); // MAC begins at 8 + 20, after four padding bytes.
      reply.write('020304050607', 28, 'hex');
      editQuery?.(reply);
    }
    done(null, reply);
  });
  return sent;
}

it('serializes RNDIS commands byte-for-byte, ignores stale replies and reads the MAC at its offset', async () => {
  const sent = emulateDevice();
  const usb = await openTaurusUsb('T123');
  expect(usb.mac).toBe('02:03:04:05:06:07');
  await usb.keepAlive();
  await usb.close();
  const firstId = sent[0].readUInt32LE(8);
  expect(
    sent.map((bytes, i) => {
      expect(bytes.readUInt32LE(8)).toBe(firstId + i);
      return bytes.toString('hex', 0, 8) + bytes.toString('hex', 12);
    }),
  ).toEqual([
    '0200000018000000010000000000000000400000', // INITIALIZE
    '040000001c00000002010101000000000000000000000000', // QUERY
    '05000000200000000e01010004000000140000000000000009000000', // SET
    '080000000c000000', // KEEPALIVE
    '030000000c000000', // HALT
  ]);
});

it.each([
  [4, 15],
  [4, 23],
  [4, 35],
  [12, 1],
  [16, 5],
  [20, 0],
  [20, 21],
])(
  'rejects malformed QUERY completions with field at offset %i set to %i',
  async (offset, value) => {
    const sent = emulateDevice(reply => reply.writeUInt32LE(value, offset));
    await expect(openTaurusUsb('T123')).rejects.toThrow(/Invalid RNDIS (completion|MAC address)/);
    expect(sent.at(-1)?.readUInt32LE()).toBe(3);
  },
);
