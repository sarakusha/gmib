import { parseMacAddress } from '@tcpip/wire';
import { Struct } from 'typed-struct';

// MS-RNDIS §§2.2.1–2.2.2. Use fixed-value initializers only for outgoing
// commands. They also write to the buffer when constructing a view over it.
export const MAX_TRANSFER = 16384;
const PACKET = 1;
const OID_CURRENT_ADDRESS = 0x01010102;
const OID_CURRENT_PACKET_FILTER = 0x0001010e;
const DIRECTED_AND_BROADCAST = 0x09;

const Packet = new Struct('RndisPacket')
  .UInt32LE('messageType')
  .UInt32LE('messageLength')
  .UInt32LE('dataOffset')
  .UInt32LE('dataLength')
  .seek(12) // out-of-band data offset, length and count
  .seek(8) // per-packet information offset and length
  .seek(8) // VC handle and reserved field
  .compile();
// DataOffset is relative to the DataOffset field itself.
const dataOrigin = Packet.getOffsetOf('dataOffset');

export function wrapFrame(frame: Uint8Array, maxPacket: number) {
  const length = Packet.baseSize + frame.length;
  // MS-RNDIS USB short packets: append a zero byte on an exact packet boundary.
  const packet = new Packet(length + Number(length % maxPacket === 0));
  packet.messageType = PACKET;
  packet.messageLength = length;
  packet.dataOffset = Packet.baseSize - dataOrigin;
  packet.dataLength = frame.length;
  const bytes = Packet.raw(packet);
  bytes.set(frame, Packet.baseSize);
  return bytes;
}

export function* readFrames(bytes: Buffer) {
  let data = bytes;
  while (data.length >= Packet.baseSize) {
    const { messageType, messageLength, dataOffset, dataLength } = new Packet(data);
    const start = dataOrigin + dataOffset;
    const end = start + dataLength;
    if (
      messageType !== PACKET ||
      messageLength > data.length ||
      start < Packet.baseSize ||
      end > messageLength ||
      dataLength < 14
    )
      return;
    yield data.subarray(start, end);
    data = data.subarray(messageLength);
  }
}

const control = (name: string, type?: number) =>
  new Struct(name).UInt32LE('messageType', type).UInt32LE('messageLength').UInt32LE('requestId');
const oidRequest = (name: string, type: number, oid: number) =>
  control(name, type)
    .UInt32LE('oid', oid)
    .UInt32LE('informationBufferLength')
    .UInt32LE('informationBufferOffset')
    .UInt32LE('deviceVcHandle');

const SetPacketFilter = oidRequest('RndisSetPacketFilter', 5, OID_CURRENT_PACKET_FILTER)
  .UInt32LE('packetFilter', DIRECTED_AND_BROADCAST)
  .compile();
const commands = {
  initialize: control('RndisInitialize', 2)
    .UInt32LE('majorVersion', 1)
    .UInt32LE('minorVersion', 0)
    .UInt32LE('maxTransferSize', MAX_TRANSFER)
    .compile(),
  halt: control('RndisHalt', 3).compile(),
  queryAddress: oidRequest('RndisQueryAddress', 4, OID_CURRENT_ADDRESS).compile(),
  setPacketFilter: SetPacketFilter,
  keepAlive: control('RndisKeepAlive', 8).compile(),
};

export type Command = keyof typeof commands;

export function makeRequest(command: Command, requestId: number) {
  const request = new commands[command]();
  const bytes = Struct.raw(request);
  request.messageLength = bytes.length;
  request.requestId = requestId;
  // Both SET and QUERY_COMPLETE count information offsets from RequestId.
  if (request instanceof SetPacketFilter) {
    const start = SetPacketFilter.getOffsetOf('packetFilter');
    request.informationBufferOffset = start - SetPacketFilter.getOffsetOf('requestId');
    request.informationBufferLength = bytes.length - start;
  }
  return { bytes, requestId, messageType: request.messageType };
}

const Notification = new Struct('RndisNotification').UInt32LE('responseAvailable').compile();

export function isResponseAvailable(bytes?: Buffer) {
  return (
    !!bytes &&
    bytes.length >= Notification.baseSize &&
    new Notification(bytes).responseAvailable === 1
  );
}

const completion = (name: string) => control(name).UInt32LE('status');
const Completion = completion('RndisCompletion').compile();
const QueryCompletion = completion('RndisQueryCompletion')
  .UInt32LE('informationBufferLength')
  .UInt32LE('informationBufferOffset')
  .compile();

export function readCompletion(bytes: Buffer, request: ReturnType<typeof makeRequest>) {
  if (bytes.length < Completion.baseSize) return undefined;
  const { messageType, messageLength, requestId, status } = new Completion(bytes);
  // Skip unsolicited status indications and stale completions.
  if (messageType !== 0x80000000 + request.messageType || requestId !== request.requestId)
    return undefined;
  if (messageLength < Completion.baseSize || messageLength > bytes.length || status !== 0)
    throw new Error('Invalid RNDIS completion for ' + request.messageType);
  return bytes.subarray(0, messageLength);
}

export function readMacAddress(bytes: Buffer) {
  if (bytes.length < QueryCompletion.baseSize) throw new Error('Invalid RNDIS MAC address');
  const { informationBufferOffset, informationBufferLength } = new QueryCompletion(bytes);
  const start = QueryCompletion.getOffsetOf('requestId') + informationBufferOffset;
  const end = start + informationBufferLength;
  if (informationBufferLength !== 6 || start < QueryCompletion.baseSize || end > bytes.length)
    throw new Error('Invalid RNDIS MAC address');
  return parseMacAddress(bytes.subarray(start, end));
}
