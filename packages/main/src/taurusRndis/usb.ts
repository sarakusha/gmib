import { randomInt } from 'node:crypto';
import { type Device, getDeviceList, InEndpoint, type Interface, OutEndpoint } from 'usb';
import {
  type Command,
  isResponseAvailable,
  makeRequest,
  MAX_TRANSFER,
  readCompletion,
  readFrames,
  readMacAddress,
  wrapFrame,
} from './rndis';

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
      if (claimed.length === 2)
        await transfer(makeRequest('halt', ++id).bytes).catch(() => undefined);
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
      // MS-RNDIS USB control exchange, also exercised by Session::round_trip in
      // https://github.com/Zorglub51/rndis-mac/blob/main/src/session.rs
      const request = async (command: Exclude<Command, 'halt'>) => {
        const sent = makeRequest(command, ++id);
        await transfer(sent.bytes);
        for (let n = 0; n < 8; n++) {
          const indication = await notify.transferAsync(8);
          if (!isResponseAvailable(indication)) throw new Error('Invalid RNDIS notification');
          const response = readCompletion(await transfer(1025), sent);
          if (response) return response;
        }
        throw new Error('Missing RNDIS completion for ' + sent.messageType);
      };
      await request('initialize');
      const mac = readMacAddress(await request('queryAddress'));
      await request('setPacketFilter');
      return {
        mac,
        close,
        keepAlive: () => request('keepAlive'),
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
