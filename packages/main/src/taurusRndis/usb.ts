import { randomInt } from 'node:crypto';
import { parseMacAddress } from '@tcpip/wire';
import { type Device, getDeviceList, InEndpoint, type Interface, OutEndpoint } from 'usb';

// MS-RNDIS, sections 2.2.1 and 2.2.2. USB control exchange also exercised by
// https://github.com/Zorglub51/rndis-mac/blob/main/src/session.rs (Session::round_trip).
const PACKET = 1,
  INITIALIZE = 2,
  HALT = 3,
  QUERY = 4,
  SET = 5,
  KEEPALIVE = 8;
const OID_CURRENT_ADDRESS = 0x01010102;
const OID_CURRENT_PACKET_FILTER = 0x0001010e;
const DIRECTED_AND_BROADCAST = 0x09;
const MAX_TRANSFER = 16384;
const HEADER = 44;

function message(type: number, id: number, ...args: number[]) {
  const bytes = Buffer.alloc(12 + args.length * 4);
  [type, bytes.length, id, ...args].forEach((value, i) => bytes.writeUInt32LE(value, i * 4));
  return bytes;
}

export function wrapFrame(frame: Uint8Array, maxPacket: number) {
  const length = HEADER + frame.length;
  // MS-RNDIS USB short packets: append a zero byte on an exact packet boundary.
  const bytes = Buffer.alloc(length + Number(length % maxPacket === 0));
  bytes.writeUInt32LE(PACKET);
  bytes.writeUInt32LE(length, 4);
  bytes.writeUInt32LE(HEADER - 8, 8);
  bytes.writeUInt32LE(frame.length, 12);
  bytes.set(frame, HEADER);
  return bytes;
}

export function* readFrames(bytes: Buffer) {
  let data = bytes;
  while (data.length >= HEADER && data.readUInt32LE() === PACKET) {
    const length = data.readUInt32LE(4);
    const start = 8 + data.readUInt32LE(8);
    const end = start + data.readUInt32LE(12);
    if (length > data.length || start < HEADER || end > length || end - start < 14) return;
    yield data.subarray(start, end);
    data = data.subarray(length);
  }
}

// Only claim the two interfaces verified on the Rockchip Taurus. Never reset
// the composite device, detach another driver or access its ADB endpoints.
function interfaces(device: Device) {
  const [control, data] = device.interfaces ?? [];
  if (
    !control ||
    !data ||
    control.interfaceNumber !== 0 ||
    data.interfaceNumber !== 1 ||
    control.descriptor.bInterfaceClass !== 0xe0 ||
    control.descriptor.bInterfaceSubClass !== 1 ||
    control.descriptor.bInterfaceProtocol !== 3 ||
    data.descriptor.bInterfaceClass !== 10
  )
    throw new Error('Unsupported Taurus RNDIS interface layout');
  const notify = control.endpoints.find(ep => ep.transferType === 3 && ep.direction === 'in');
  const input = data.endpoints.find(ep => ep.transferType === 2 && ep.direction === 'in');
  const output = data.endpoints.find(ep => ep.transferType === 2 && ep.direction === 'out');
  if (!(
    notify instanceof InEndpoint &&
    input instanceof InEndpoint &&
    output instanceof OutEndpoint
  ))
    throw new Error('Missing Taurus RNDIS endpoints');
  return { control, data, notify, input, output };
}

export async function openTaurusUsb(serial: string) {
  const devices = getDeviceList().filter(
    ({ deviceDescriptor: d }) => d.idVendor === 0x2207 && d.idProduct === 0x0013 && d.iSerialNumber,
  );
  for (const device of devices) {
    device.open();
    const claimed: Interface[] = [];
    let id = randomInt(1, 0x7fffffff);
    const transfer = (payload: number | Buffer) =>
      new Promise<Buffer>((resolve, reject) => {
        const read = typeof payload === 'number';
        device.controlTransfer(read ? 0xa1 : 0x21, read ? 1 : 0, 0, 0, payload, (error, result) =>
          error ? reject(error) : resolve(Buffer.isBuffer(result) ? result : Buffer.alloc(0)),
        );
      });
    const close = async () => {
      if (claimed.length === 2) await transfer(message(HALT, ++id)).catch(() => undefined);
      for (const iface of claimed.reverse()) await iface.releaseAsync().catch(() => undefined);
      device.close();
    };
    try {
      device.timeout = 1500;
      const sn = await new Promise<string | undefined>((resolve, reject) =>
        device.getStringDescriptor(device.deviceDescriptor.iSerialNumber, (error, value) =>
          error ? reject(error) : resolve(value),
        ),
      );
      if (sn !== serial) {
        device.close();
        continue;
      }
      const { control, data, notify, input, output } = interfaces(device);
      for (const iface of [control, data]) {
        iface.claim();
        claimed.push(iface);
      }
      notify.timeout = output.timeout = 1500;
      const request = async (type: number, ...args: number[]) => {
        await transfer(message(type, ++id, ...args));
        for (let n = 0; n < 8; n++) {
          const indication = await notify.transferAsync(8);
          if (!indication || indication.length < 4 || indication.readUInt32LE() !== 1)
            throw new Error('Invalid RNDIS notification');
          const response = await transfer(1025);
          // Skip unsolicited status indications and stale completions.
          if (
            response.length < 16 ||
            response.readUInt32LE() !== 0x80000000 + type ||
            response.readUInt32LE(8) !== id
          )
            continue;
          const size = response.readUInt32LE(4);
          if (size < 16 || size > response.length || response.readUInt32LE(12) !== 0)
            throw new Error('Invalid RNDIS completion for ' + type);
          return response.subarray(0, size);
        }
        throw new Error('Missing RNDIS completion for ' + type);
      };
      await request(INITIALIZE, 1, 0, MAX_TRANSFER);
      const response = await request(QUERY, OID_CURRENT_ADDRESS, 0, 0, 0);
      const offset = 8 + response.readUInt32LE(20);
      if (response.readUInt32LE(16) !== 6 || offset < 24 || offset + 6 > response.length)
        throw new Error('Invalid RNDIS MAC address');
      const mac = parseMacAddress(response.subarray(offset, offset + 6));
      await request(SET, OID_CURRENT_PACKET_FILTER, 4, 20, 0, DIRECTED_AND_BROADCAST);
      return {
        mac,
        close,
        keepAlive: () => request(KEEPALIVE),
        write: (frame: Uint8Array) =>
          output.transferAsync(wrapFrame(frame, output.descriptor.wMaxPacketSize)),
        listen: (onFrame: (frame: Buffer) => void, onError: (error: Error) => void) => {
          // libusb may report an unplug while the second bulk read is still pending.
          // Wait for both callbacks before releasing the data interface.
          const drained = new Promise<void>(resolve => input.once('end', resolve));
          input.on('error', onError);
          input.on('data', (bytes: Buffer) => {
            for (const frame of readFrames(bytes)) onFrame(frame);
          });
          input.startPoll(2, MAX_TRANSFER);
          return () => {
            if (input.pollActive) input.stopPoll();
            return drained;
          };
        },
      };
    } catch (error) {
      await close();
      throw error;
    }
  }
  throw new Error('Taurus USB device not found');
}
