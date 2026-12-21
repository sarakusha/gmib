import { randomInt } from 'node:crypto';
import { type Device, getDeviceList, InEndpoint, type Interface, OutEndpoint, usb } from 'usb';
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

const ROCKCHIP_VENDOR_ID = 0x2207;
const TAURUS_PRODUCT_ID = 0x0013;
const CONTROL_INTERFACE = 0;
const DATA_INTERFACE = 1;
const RNDIS_SUBCLASS = 1;
const RNDIS_PROTOCOL = 3;
const TRANSFER_TIMEOUT_MS = 1500;
const NOTIFICATION_BYTES = 8;
const CONTROL_RESPONSE_BYTES = 1025;
const MAX_RESPONSE_ATTEMPTS = 8;

// USB CDC class requests on the RNDIS control interface.
const CLASS_INTERFACE = usb.LIBUSB_REQUEST_TYPE_CLASS | usb.LIBUSB_RECIPIENT_INTERFACE;
const SEND_ENCAPSULATED_COMMAND = 0;
const GET_ENCAPSULATED_RESPONSE = 1;

// Only claim the two interfaces verified on the Rockchip Taurus. Never reset
// the composite device, detach another driver or access its ADB endpoints.
function interfaces(device: Device) {
  const [control, data] = device.interfaces ?? [];
  if (
    !control ||
    !data ||
    control.interfaceNumber !== CONTROL_INTERFACE ||
    data.interfaceNumber !== DATA_INTERFACE ||
    control.descriptor.bInterfaceClass !== usb.LIBUSB_CLASS_WIRELESS ||
    control.descriptor.bInterfaceSubClass !== RNDIS_SUBCLASS ||
    control.descriptor.bInterfaceProtocol !== RNDIS_PROTOCOL ||
    data.descriptor.bInterfaceClass !== usb.LIBUSB_CLASS_DATA
  )
    throw new Error('Unsupported Taurus RNDIS interface layout');
  const notify = control.endpoints.find(
    ep => ep.transferType === usb.LIBUSB_TRANSFER_TYPE_INTERRUPT && ep.direction === 'in',
  );
  const input = data.endpoints.find(
    ep => ep.transferType === usb.LIBUSB_TRANSFER_TYPE_BULK && ep.direction === 'in',
  );
  const output = data.endpoints.find(
    ep => ep.transferType === usb.LIBUSB_TRANSFER_TYPE_BULK && ep.direction === 'out',
  );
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
    ({ deviceDescriptor: d }) =>
      d.idVendor === ROCKCHIP_VENDOR_ID && d.idProduct === TAURUS_PRODUCT_ID && d.iSerialNumber,
  );
  for (const device of devices) {
    device.open();
    const claimed: Interface[] = [];
    let id = randomInt(1, 0x7fffffff);
    const transfer = (payload: number | Buffer) =>
      new Promise<Buffer>((resolve, reject) => {
        const read = typeof payload === 'number';
        const direction = read ? usb.LIBUSB_ENDPOINT_IN : usb.LIBUSB_ENDPOINT_OUT;
        device.controlTransfer(
          CLASS_INTERFACE | direction,
          read ? GET_ENCAPSULATED_RESPONSE : SEND_ENCAPSULATED_COMMAND,
          0,
          CONTROL_INTERFACE,
          payload,
          (error, result) =>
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
      device.timeout = TRANSFER_TIMEOUT_MS;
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
      notify.timeout = output.timeout = TRANSFER_TIMEOUT_MS;
      // MS-RNDIS USB control exchange, also exercised by Session::round_trip in
      // https://github.com/Zorglub51/rndis-mac/blob/main/src/session.rs
      const request = async (command: Exclude<Command, 'halt'>) => {
        const sent = makeRequest(command, ++id);
        await transfer(sent.bytes);
        for (let n = 0; n < MAX_RESPONSE_ATTEMPTS; n++) {
          const indication = await notify.transferAsync(NOTIFICATION_BYTES);
          if (!isResponseAvailable(indication)) throw new Error('Invalid RNDIS notification');
          const response = readCompletion(await transfer(CONTROL_RESPONSE_BYTES), sent);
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
