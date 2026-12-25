import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { Address, NmsDatagram, NmsServiceType, NmsValueType, TimeoutError } from '@nibus/core';
import type { IDevice, INibusConnection } from '@nibus/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { inspectCharonFirmware, updateCharon } from './charonFirmware';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }));

let directory: string;
let filename: string;
let image: Buffer;
let sha256: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'charon-'));
  filename = join(directory, 'firmware.CHR');
  // Synthetic CHR2 with checksums calculated independently with Python.
  image = Buffer.alloc(120832, 0xa3);
  image.writeUInt32LE(42, 120556);
  image.write('CHR2', 120560);
  image.writeUInt32LE(0x70050241, 120564);
  image.writeUInt32LE(0x202, 120568);
  image.writeUInt32LE(0x4b8b2716, 120572);
  await writeFile(filename, image);
  ({ sha256 } = await inspectCharonFirmware(filename));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(delay).mockReset();
  await rm(directory, { recursive: true });
});

function gateway(tcp = true) {
  const address = new Address('::1:01');
  const registers: Record<number, number> = {
    2: 0xc1010202,
    0x131: 0,
    0x180: 1,
    0x181: 0,
    0x183: 0,
    0x184: 2,
    0x197: Number(tcp),
    0x198: Number(!tcp),
    0x1a5: 41,
  };
  const commands: NmsDatagram[] = [];
  const reads: number[] = [];
  const response = (req: NmsDatagram, nms: Buffer, id = req.id) =>
    new NmsDatagram({
      destination: req.source,
      source: address,
      service: req.service,
      isResponse: true,
      id,
      nms,
    });
  const control = {
    mac: '00:11:22:33:44:55',
    id: 464,
    size: 120832,
    intercept: (_req: NmsDatagram): number | undefined => undefined,
  };
  const receive = (req: NmsDatagram) => {
    if (req.service === NmsServiceType.Read) {
      reads.push(req.id);
      if (req.id === 0x13d) return response(req, Buffer.from('\x00\x1e' + control.mac + '\x00'));
      if (!(req.id in registers)) throw new Error('Unsupported register');
      const value = registers[req.id];
      if (req.id === 0x131) return response(req, Buffer.from([0, NmsValueType.Boolean, value]));
      if (req.id === 0x197 || req.id === 0x198)
        return response(req, Buffer.from([0, NmsValueType.UInt8, value]));
      const nms = Buffer.alloc(6);
      nms[1] = NmsValueType.UInt32;
      nms.writeUInt32LE(value, 2);
      return response(req, nms);
    }
    commands.push(req);
    const error = control.intercept(req);
    if (error) return response(req, Buffer.from([error]));
    if (req.service === NmsServiceType.RequestDomainDownload) {
      const nms = Buffer.alloc(5);
      nms.writeUInt32LE(control.size, 1);
      return response(req, nms, control.id);
    }
    if (req.service === NmsServiceType.VerifyDomainChecksum) registers[0x1a5] = 42;
    return response(req, Buffer.from([0]));
  };
  const candidates: IDevice[] = [];
  const connection = {
    description: { category: tcp ? 'charon' : 'siolynx' },
    session: { devices: { get: () => candidates } },
    sendDatagram: (req: NmsDatagram) => Promise.resolve(receive(req)),
  } as unknown as INibusConnection;
  const device = { address, connection } as IDevice;
  Reflect.defineMetadata('mib', 'charon', device);
  if (tcp) connection.owner = device;
  candidates.push(device);
  const progress = vi.fn();
  const run = () => updateCharon(device, filename, sha256, progress);
  return { run, device, candidates, connection, commands, registers, reads, progress, control };
}

describe('Charon package', () => {
  it('exposes only the metadata and recognizes the legacy header without a build number', async () => {
    expect(await inspectCharonFirmware(filename)).toEqual({
      version: '2.2',
      build: 42,
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    image.writeUInt32LE(0xffffffff, 120556);
    image.writeUInt32LE(0x200, 120568);
    image.writeUInt32LE(0x5abf48af, 120572);
    await writeFile(filename, image);
    expect(await inspectCharonFirmware(filename)).toMatchObject({
      version: '2.0',
      build: undefined,
    });
  });

  it.each([0, 120560, 120564, 120572])('rejects corruption at offset %i', async offset => {
    image[offset] ^= 1;
    await writeFile(filename, image);
    await expect(inspectCharonFirmware(filename)).rejects.toThrow(/CRC32|AT32/);
  });

  it('rejects wrong size, wrong extension and a changed signature before device access', async () => {
    const { run, reads } = gateway();
    await writeFile(filename + '.bin', image);
    await expect(inspectCharonFirmware(filename + '.bin')).rejects.toThrow(/chr/);
    await writeFile(filename, image.subarray(1));
    await expect(run()).rejects.toThrow(/120 832/);
    image[120831] ^= 1;
    await writeFile(filename, image);
    await expect(run()).rejects.toThrow(/изменился/);
    expect(reads).toEqual([]);
  });
});

describe('Charon NMS update', () => {
  it('sends one complete domain with one sender, exact offsets and CRC16 via RS-485', async () => {
    const { run, commands, progress, device, reads } = gateway(false);
    await expect(run()).resolves.toBe(device);
    expect(reads).toContain(0x198);
    expect(reads).not.toContain(0x197);
    expect(commands).toHaveLength(2161);
    expect(commands[0].service).toBe(10);
    expect(commands[0].nms.toString()).toBe('CHARON2 ');
    expect(commands[1].service).toBe(11);
    expect(
      commands.every(
        req => req.source.equals(commands[0].source) && req.destination.equals(device.address),
      ),
    ).toBe(true);
    expect(commands.slice(1).every(req => req.id === 464)).toBe(true);
    const blocks = commands.slice(2, -1);
    expect(
      blocks.every(
        (req, i) =>
          req.service === NmsServiceType.DownloadSegment && req.nms.readUInt32LE() === i * 56,
      ),
    ).toBe(true);
    expect(Buffer.concat(blocks.map(req => req.nms.subarray(4))).equals(image)).toBe(true);
    const last = commands.at(-1)!;
    expect(last.service).toBe(14);
    expect(last.nms.toString('hex')).toBe('0000000000d80100fc2a');
    expect(progress.mock.calls.flat()).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
  });

  it.each([
    [2, 0xc1010106],
    [2, 0xc1020202],
    [0x197, 0],
    [0x131, 1],
    [0x180, 0],
    [0x181, 1],
    [0x184, 1],
    [0x1a5, 42],
    [0x1a5, 43],
  ])('stops before opening the domain for register %i value %i', async (id, value) => {
    const { run, registers, commands } = gateway();
    registers[id] = value;
    await expect(run()).rejects.toThrow();
    expect(commands).toHaveLength(0);
  });

  it('allows 2.0 devices without policy and build registers', async () => {
    const { run, registers, control, commands } = gateway();
    registers[2] = 0xc1010200;
    delete registers[0x197];
    delete registers[0x1a5];
    control.size = 0;
    await expect(run()).rejects.toThrow(/Домен/);
    expect(commands).toHaveLength(1);
  });

  it('retries only an unacknowledged segment, then stops at an explicit rejection', async () => {
    const { run, commands, control } = gateway();
    control.intercept = req => {
      if (commands.length === 3) throw new TimeoutError();
      return req.service === NmsServiceType.DownloadSegment && req.nms.readUInt32LE() === 56
        ? 0xe6
        : undefined;
    };
    await expect(run()).rejects.toThrow(/отклонил/);
    expect(commands.map(req => req.service)).toEqual([10, 11, 12, 12, 12]);
    expect(commands[2]).toBe(commands[3]);
  });

  it.each([
    [10, 1],
    [11, 2],
    [12, 5],
  ])('bounds timeout retries for service %i', async (service, count) => {
    const { run, commands, control } = gateway();
    control.intercept = req => {
      if (Number(req.service) === service) throw new TimeoutError();
      return undefined;
    };
    await expect(run()).rejects.toThrow(TimeoutError);
    expect(commands).toHaveLength(count);
  });

  it('does not resume a transfer on a changed connection', async () => {
    const { run, commands, control, device } = gateway();
    control.intercept = () => {
      device.connection = gateway().connection;
      return undefined;
    };
    await expect(run()).rejects.toThrow(/изменилось/);
    expect(commands).toHaveLength(1);
  });

  it('does not retry or wait for reboot after a negative verification reply', async () => {
    const { run, commands, control, registers } = gateway();
    registers[0x183] = 2;
    control.intercept = req =>
      req.service === NmsServiceType.VerifyDomainChecksum ? 0xe6 : undefined;
    await expect(run()).rejects.toThrow(/подпись/);
    expect(
      commands.filter(req => req.service === NmsServiceType.VerifyDomainChecksum),
    ).toHaveLength(1);
    expect(delay).not.toHaveBeenCalled();
  });

  it('does not confirm a different gateway with the same NiBUS address and build', async () => {
    const { run, connection, candidates } = gateway();
    const other = gateway();
    other.control.mac = 'AA:BB:CC:DD:EE:FF';
    other.registers[0x1a5] = 42;
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    vi.mocked(delay).mockImplementationOnce(() => {
      Object.assign(connection, { isClosed: true });
      candidates.push(other.device);
      now.mockReturnValue(91000);
      return Promise.resolve();
    });
    await expect(run()).rejects.toThrow(/подтвердить/);
    expect(other.reads).toEqual([0x13d]);
  });

  it('checks the MAC of each new TCP owner before verifying only the matching build', async () => {
    const { run, connection, candidates } = gateway();
    const existing = gateway();
    candidates.push(existing.device);
    const other = gateway();
    other.control.mac = 'AA:BB:CC:DD:EE:FF';
    const next = gateway();
    next.registers[0x1a5] = 42;
    vi.mocked(delay).mockImplementationOnce(() => {
      Object.assign(connection, { isClosed: true });
      candidates.push(other.device, next.device);
      return Promise.resolve();
    });
    await expect(run()).resolves.toBe(next.device);
    expect(existing.reads).toEqual([]);
    expect(other.reads).toEqual([0x13d]);
    expect(next.reads).toEqual([0x13d, 0x181, 0x184, 2, 0x1a5]);
    expect([...other.commands, ...next.commands]).toEqual([]);
  });

  it.each(['duplicate', 'unreadable', 'replaced', 'new duplicate'])(
    'does not confirm a gateway on an ambiguous or changed port: %s',
    async scenario => {
      const { run, connection, candidates } = gateway();
      const next = gateway();
      const other = gateway();
      next.registers[0x1a5] = 42;
      other.registers[0x1a5] = 42;
      if (scenario === 'unreadable') other.control.mac = 'invalid';
      const send = next.connection.sendDatagram;
      next.connection.sendDatagram = async request => {
        const response = await send(request);
        if (request instanceof NmsDatagram && request.id === 0x1a5) {
          if (scenario === 'replaced') next.connection.owner = other.device;
          if (scenario === 'new duplicate') candidates.push(other.device);
        }
        return response;
      };
      const now = vi.spyOn(Date, 'now').mockReturnValue(0);
      vi.mocked(delay).mockImplementationOnce(() => {
        Object.assign(connection, { isClosed: true });
        candidates.push(next.device);
        if (scenario === 'duplicate' || scenario === 'unreadable') candidates.push(other.device);
        now.mockReturnValue(91000);
        return Promise.resolve();
      });
      await expect(run()).rejects.toThrow(/подтвердить/);
      if (scenario === 'duplicate' || scenario === 'unreadable') {
        expect(next.reads).toEqual([0x13d]);
        expect(other.reads).toEqual([0x13d]);
      }
    },
  );

  it('does not disambiguate duplicate downstream NiBUS addresses by object identity', async () => {
    const { run, connection, candidates } = gateway(false);
    const other = gateway(false);
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    vi.mocked(delay).mockImplementationOnce(() => {
      other.device.connection = connection;
      candidates.push(other.device);
      now.mockReturnValue(91000);
      return Promise.resolve();
    });
    await expect(run()).rejects.toThrow(/подтвердить/);
  });

  it('stops transfer if a TCP connection changes owner without closing', async () => {
    const { run, connection, control, commands } = gateway();
    control.intercept = () => {
      connection.owner = gateway().device;
      return undefined;
    };
    await expect(run()).rejects.toThrow(/изменилось/);
    expect(commands).toHaveLength(1);
  });

  it('on lost activation ACK waits for a new connection, trial and confirmation', async () => {
    const { run, commands, control, candidates, connection } = gateway();
    const other = gateway();
    candidates.push(other.device);
    const next = gateway();
    next.registers[0x1a5] = 42;
    next.registers[0x181] = 3;
    control.intercept = req => {
      if (req.service === NmsServiceType.VerifyDomainChecksum) {
        Object.assign(connection, { isClosed: true, owner: undefined });
        candidates.shift();
        throw new TimeoutError();
      }
      return undefined;
    };
    vi.mocked(delay)
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => {
        candidates.push(next.device);
        return Promise.resolve();
      })
      .mockImplementationOnce(() => {
        next.registers[0x181] = 0;
        next.registers[0x184] = 1;
        return Promise.resolve();
      })
      .mockImplementationOnce(() => {
        next.registers[0x184] = 2;
        return Promise.resolve();
      });
    await expect(run()).resolves.toBe(next.device);
    expect(delay).toHaveBeenCalledTimes(4);
    expect(other.reads).toEqual([]);
    expect(
      commands.filter(req => req.service === NmsServiceType.VerifyDomainChecksum),
    ).toHaveLength(1);
  });

  it.each([
    [0x184, 3, /откат/],
    [0x1a5, 41, /не совпала/],
    [2, 0xc1010201, /не совпала/],
  ] as const)('checks register %i after reboot', async (id, value, message) => {
    const { run, registers } = gateway();
    vi.mocked(delay).mockImplementationOnce(() => {
      registers[id] = value;
      return Promise.resolve();
    });
    await expect(run()).rejects.toThrow(message);
  });
});
