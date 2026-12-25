import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import type { Address, IDevice, INibusConnection } from '@nibus/core';
import {
  createNmsDownloadSegment,
  createNmsInitiateDownloadSequence,
  createNmsRead,
  createNmsRequestDomainDownload,
  createNmsVerifyDomainChecksum,
  NmsDatagram,
  NmsServiceType,
  TimeoutError,
} from '@nibus/core';
import { crc16ccitt, crc32 } from 'crc';
import debugFactory from 'debug';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:charonFirmware`);

// Charon/tools/package2.py and Charon/include/update_layout.h
const imageSize = 59 * 2048;
const header = imageSize - 272;
const domain = 0x1d0;
const segmentSize = 56;
const buildVersion = 0x0202;
const registers = {
  version: 0x002,
  pending: 0x131,
  mac: 0x13d,
  boot: 0x180,
  state: 0x181,
  error: 0x183,
  result: 0x184,
  ethernetUpdate: 0x197,
  serialUpdate: 0x198,
  build: 0x1a5,
};

export type FirmwareInfo = { version: string; build?: number; sha256: string };
type Firmware = FirmwareInfo & { image: Buffer; revision: number };

async function loadFirmware(filename: string): Promise<Firmware> {
  const file = await stat(filename);
  if (!/\.chr$/i.test(filename) || !file.isFile() || file.size !== imageSize)
    throw new Error('Выберите файл Charon AT32 с расширением .chr размером 120 832 байта.');
  const image = await readFile(filename);
  if (
    image.length !== imageSize ||
    image.toString('latin1', header, header + 4) !== 'CHR2' ||
    image.readUInt32LE(header + 4) !== 0x70050241
  )
    throw new Error('Файл не предназначен для Charon AT32.');
  if (crc32(image.subarray(0, header)) !== image.readUInt32LE(header + 12))
    throw new Error('Файл прошивки повреждён. Не совпадает CRC32.');
  const revision = image.readUInt32LE(header + 8);
  const build = revision >= buildVersion ? image.readUInt32LE(header - 4) : undefined;
  if (revision < 0x0200 || revision > 0xffff || build === 0 || build === 0xffffffff)
    throw new Error('Недопустимая версия или сборка Charon.');
  const version = `${revision >> 8}.${revision & 0xff}`;
  return {
    image,
    revision,
    version,
    build,
    sha256: createHash('sha256').update(image).digest('hex'),
  };
}

export async function inspectCharonFirmware(filename: string): Promise<FirmwareInfo> {
  const { version, build, sha256 } = await loadFirmware(filename);
  return { version, build, sha256 };
}

async function request(connection: INibusConnection, req: NmsDatagram): Promise<NmsDatagram> {
  const reply = await connection.sendDatagram(req);
  if (
    !reply ||
    Array.isArray(reply) ||
    !reply.isResponseFor(req) ||
    !reply.source.equals(req.destination) ||
    (req.service !== NmsServiceType.RequestDomainDownload && reply.id !== req.id)
  )
    throw new Error('Неожиданный ответ на запрос к Charon.');
  return reply;
}

// Direct reads avoid cached values and also work with older external MIBs.
async function read(connection: INibusConnection, address: Address, id: number): Promise<number> {
  const reply = await request(connection, createNmsRead(address, id));
  const value: unknown = reply.value;
  if (reply.status !== 0 || (typeof value !== 'number' && typeof value !== 'boolean'))
    throw new Error(`Не удалось прочитать свойство Charon 0x${id.toString(16)}.`);
  return Number(value);
}

async function readVersion(connection: INibusConnection, address: Address): Promise<number> {
  const version = await read(connection, address, registers.version);
  if (version >>> 16 !== 0xc101 || (version & 0xffff) < 0x0200)
    throw new Error('Для обновления нужен Charon AT32 с прошивкой 2.0 или новее.');
  return version & 0xffff;
}

type Target = {
  device: IDevice;
  connection: INibusConnection;
  address: Address;
  tcp: boolean;
};

async function readMac(connection: INibusConnection, address: Address): Promise<string> {
  const { status, value } = await request(connection, createNmsRead(address, registers.mac));
  if (status !== 0 || typeof value !== 'string' || !/^([\da-f]{2}:){5}[\da-f]{2}$/i.test(value))
    throw new Error('Не удалось определить MAC Ethernet шлюза Charon.');
  return value.toUpperCase();
}

async function preflight(target: Target, firmware: Firmware): Promise<void> {
  const { address, connection, tcp } = target;
  const version = await readVersion(connection, address);
  const get = (id: number) => read(connection, address, id);
  if (!(await get(registers.boot))) throw new Error('Загрузчик Charon недоступен.');
  if (version >= 0x0201) {
    if (!(await get(tcp ? registers.ethernetUpdate : registers.serialUpdate)))
      throw new Error(
        `Обновление по ${tcp ? 'Ethernet' : 'RS-485'} запрещено в настройках Charon.`,
      );
  }
  if (
    version >= buildVersion &&
    (firmware.revision < version ||
      (firmware.revision === version &&
        firmware.build !== undefined &&
        firmware.build <= (await get(registers.build))))
  )
    throw new Error('Установлена та же или более новая сборка Charon.');
  if (await get(registers.pending)) throw new Error('Дождитесь сохранения настроек Charon.');
  const state = await get(registers.state);
  if ((state !== 0 && state !== 4) || (await get(registers.result)) === 1)
    throw new Error('Предыдущее обновление Charon ещё не завершено.');
}

async function transfer(
  target: Target,
  firmware: Firmware,
  progress: (percent: number) => void,
): Promise<void> {
  const { image } = firmware;
  const { address, device, connection } = target;
  const first = createNmsRequestDomainDownload(address, 'CHARON2 ');
  // Charon binds the entire transfer to the first sender. The NiBUS factories
  // otherwise generate a different source address for each request.
  function bindSender({ service, id, nms }: NmsDatagram): NmsDatagram {
    return new NmsDatagram({
      destination: address,
      source: first.source,
      service,
      id,
      nms,
      timeout: 5000,
    });
  }

  function checkConnection(): void {
    if (
      device.connection !== connection ||
      connection.isClosed ||
      (target.tcp && connection.owner !== device) ||
      !device.address.equals(address)
    )
      throw new Error('Соединение с Charon изменилось. Передача остановлена.');
  }

  async function send(command: NmsDatagram): Promise<NmsDatagram> {
    const req = bindSender(command);
    for (let attempt = 1; ; attempt += 1) {
      checkConnection();
      try {
        const reply = await request(connection, req);
        if (reply.status !== 0)
          throw new Error(
            `Charon отклонил команду ${req.service}. Проверьте разрешение на обновление и состояние шлюза.`,
          );
        return reply;
      } catch (error) {
        if (
          req.service !== NmsServiceType.DownloadSegment ||
          !(error instanceof TimeoutError) ||
          attempt >= 3
        )
          throw error;
      }
    }
  }

  const info = await send(first);
  if (info.id !== domain || info.value !== image.length)
    throw new Error('Домен загрузки Charon не соответствует пакету.');
  await send(createNmsInitiateDownloadSequence(address, domain));
  let percent = 0;
  for (let offset = 0; offset < image.length; offset += segmentSize) {
    const block = image.subarray(offset, offset + segmentSize);
    await send(createNmsDownloadSegment(address, domain, offset, block));
    const next = Math.floor(((offset + block.length) * 100) / image.length);
    if (next !== percent) progress(next);
    percent = next;
  }
  const verify = bindSender(
    createNmsVerifyDomainChecksum(address, domain, 0, image.length, crc16ccitt(image, 0)),
  );
  checkConnection();
  let reply: NmsDatagram;
  try {
    reply = await request(connection, verify);
  } catch (error) {
    // The device may reboot before the final ACK arrives. Never resend activation.
    if (error instanceof TimeoutError || connection.isClosed) return;
    throw error;
  }
  if (reply.status !== 0) {
    const error = await read(connection, address, registers.error).catch(() => undefined);
    if (error === 2) throw new Error('Charon отклонил подпись или контрольную сумму прошивки.');
    if (error === 3) throw new Error('Charon запретил повтор или понижение версии.');
    throw new Error(
      'Charon отклонил проверку прошивки. Проверьте состояние обновления в свойствах.',
    );
  }
}

function bootCandidates(target: Target, existing: Set<INibusConnection | undefined>) {
  const { address, connection, tcp } = target;
  return connection.session.devices.get().flatMap(device => {
    const active = device.connection;
    if (
      !active ||
      active.isClosed ||
      !device.address.equals(address) ||
      Reflect.getMetadata('mib', device) !== 'charon'
    )
      return [];
    // A downstream device must never be replaced by its gateway. Only a
    // directly connected TCP owner may reappear on a new port after reboot.
    if (!connection.isClosed) {
      if (active !== connection) return [];
    } else if (!tcp || existing.has(active)) return [];
    if (tcp && (active.description.category !== 'charon' || active.owner !== device)) return [];
    return [{ device, active }];
  });
}

async function confirmBoot(
  target: Target,
  firmware: Firmware,
  mac: string | undefined,
  existing: Set<INibusConnection | undefined>,
): Promise<IDevice> {
  const { address } = target;
  // Before reset, update_result can already be 2 while update_state is 3.
  // Trial boot takes at least 15 seconds. TCP discovery may assign a new IP and device ID.
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    await delay(3000);
    const candidates = bootCandidates(target, existing);
    if (!candidates.length) continue;
    const unchanged = () => {
      const current = bootCandidates(target, existing);
      return (
        current.length === candidates.length &&
        current.every(
          ({ device, active }, i) =>
            device === candidates[i].device && active === candidates[i].active,
        )
      );
    };
    // Read each new port in parallel, with the normal NiBUS request timeout.
    // Unknown identities cannot rule out a duplicate MAC. Retry a fresh snapshot.
    let matches = candidates;
    if (mac) {
      const identities = await Promise.all(
        candidates.map(async ({ active }) => {
          try {
            return await readMac(active, address);
          } catch (error) {
            debug('Cannot identify Charon on %s after reboot: %O', active.path, error);
            return undefined;
          }
        }),
      );
      if (identities.includes(undefined) || !unchanged()) continue;
      matches = candidates.filter((_, i) => identities[i] === mac);
    }
    if (matches.length !== 1) {
      debug('Charon reboot: %d matching gateways on %d ports', matches.length, candidates.length);
      continue;
    }
    const [{ device, active }] = matches;
    if (active === target.connection && device !== target.device) continue;
    const get = (id: number) => read(active, address, id);
    try {
      if ((await get(registers.state)) !== 0) continue;
      const result = await get(registers.result);
      if (result === 3) throw new Error('Загрузчик Charon отклонил прошивку или выполнил откат.');
      if (result !== 2) continue;
      if (
        (await readVersion(active, address)) !== firmware.revision ||
        (firmware.build !== undefined && (await get(registers.build)) !== firmware.build)
      )
        throw new Error('После перезагрузки версия или сборка Charon не совпала с пакетом.');
      if (unchanged()) return device;
    } catch (error) {
      if (!(error instanceof TimeoutError) && unchanged()) throw error;
    }
  }
  debug(
    'Charon reboot confirmation timed out on %s, expected version %s, build %s',
    target.connection.path,
    firmware.version,
    firmware.build,
  );
  throw new Error('Не удалось подтвердить запуск Charon. Проверьте версию и сборку.');
}

export async function updateCharon(
  device: IDevice,
  filename: string,
  sha256: string,
  progress: (percent: number) => void,
): Promise<IDevice> {
  const { connection, address } = device;
  if (
    !connection ||
    connection.isClosed ||
    address.isEmpty ||
    address.isBroadcast ||
    Reflect.getMetadata('mib', device) !== 'charon'
  )
    throw new Error('Выберите подключённый шлюз Charon с адресом NiBUS.');
  const tcp = connection.description.category === 'charon' && connection.owner === device;
  const target = { device, connection, address, tcp };
  const firmware = await loadFirmware(filename);
  if (firmware.sha256 !== sha256) throw new Error('Файл изменился. Выберите прошивку заново.');
  await preflight(target, firmware);
  const mac = tcp ? await readMac(connection, address) : undefined;
  const existing = new Set(connection.session.devices.get().map(item => item.connection));
  await transfer(target, firmware, progress);
  return confirmBoot(target, firmware, mac, existing);
}
