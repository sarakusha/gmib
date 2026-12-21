import path from 'node:path';
import { Duplex } from 'node:stream';
import { Worker } from 'node:worker_threads';
import { TaurusClient, type TaurusPlayerInfo } from '@novastar/taurus';

import { acquireLease, dhcpRequest, newDhcpXid, parseLease } from './dhcp';
import { ETHER_TYPE_OFFSET, EtherType } from './ethernet';
import { openTaurusUsb } from './usb';

// RFC 2131 §§3.3, 4.4.5. Use the default T2 on the private USB link.
const INFINITE_LEASE_SECONDS = 0xffffffff;
const DEFAULT_REBIND_FRACTION = 0.875;
const MAX_TIMER_MS = 0x7fffffff;

type Usb = Awaited<ReturnType<typeof openTaurusUsb>>;
type Reply = {
  player?: TaurusPlayerInfo;
  frame?: Uint8Array;
  id?: number;
} & Parameters<typeof Duplex.fromWeb>[0];

export async function openRndisSession(
  serial: string,
  signal: AbortSignal,
  workerFile = path.join(__dirname, 'taurus-network.mjs'),
) {
  signal.throwIfAborted();
  const usb = await openTaurusUsb(serial);
  const closed = new AbortController();
  const sockets = new Set<Duplex>();
  const writes = new Set<Promise<number>>();
  const pending = new Map<number, (streams: Reply) => void>();
  const ready = Promise.withResolvers<TaurusPlayerInfo>();
  let stop: (() => Promise<void>) | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let rebind: NodeJS.Timeout | undefined;
  let expiry: NodeJS.Timeout | undefined;
  let worker: Worker | undefined;
  let keepAlive: ReturnType<Usb['keepAlive']> | undefined;
  let closing: Promise<void> | undefined;
  let onDhcp: ((frame: Buffer) => void) | undefined;
  let nextId = 0;

  const close = (error = new Error('Taurus USB session closed')) => {
    closing ??= Promise.resolve().then(async () => {
      signal.removeEventListener('abort', abort);
      clearInterval(heartbeat);
      clearTimeout(expiry);
      clearTimeout(rebind);
      closed.abort(error);
      for (const socket of sockets) socket.destroy();
      pending.clear();
      await stop?.();
      await Promise.allSettled([...writes, keepAlive, worker?.terminate()]);
      await usb.close();
    });
    return closing;
  };
  const fail = (error: Error) => void close(error).catch(() => undefined);
  const abort = () => fail(new Error('Taurus USB discovery stopped'));
  const wait = <T>(promise: Promise<T>, stage: string, ms = 3000): Promise<T> =>
    new Promise((resolve, reject) => {
      const aborted = () => {
        clearTimeout(timer);
        reject(closed.signal.reason as Error);
      };
      closed.signal.throwIfAborted();
      const timer = setTimeout(() => fail(new Error('Taurus USB timeout: ' + stage)), ms);
      closed.signal.addEventListener('abort', aborted, { once: true });
      void promise.then(resolve, reject).finally(() => {
        clearTimeout(timer);
        closed.signal.removeEventListener('abort', aborted);
      });
    });
  const send = (frame: Uint8Array) => {
    if (closing) return;
    if (writes.size >= 64) return fail(new Error('Taurus USB transmit overflow'));
    const write = usb.write(frame);
    writes.add(write);
    void write.catch(fail).finally(() => writes.delete(write));
  };
  const openSocket = async (port: number) => {
    closed.signal.throwIfAborted();
    const id = ++nextId;
    const result = Promise.withResolvers<Reply>();
    pending.set(id, result.resolve);
    worker?.postMessage({ id, port });
    const streams = await wait(result.promise, 'TCP/' + port, 5000);
    closed.signal.throwIfAborted();
    const socket = Duplex.fromWeb({ readable: streams.readable, writable: streams.writable });
    sockets.add(socket);
    socket.once('close', () => {
      sockets.delete(socket);
      if (!closing) worker?.postMessage({ id, close: true });
    });
    return socket;
  };
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', abort, { once: true });
    stop = usb.listen(frame => {
      if (closing) return;
      const type = frame.readUInt16BE(ETHER_TYPE_OFFSET);
      if (type !== EtherType.IPv4 && type !== EtherType.ARP) return;
      onDhcp?.(frame);
      worker?.postMessage({ frame });
    }, fail);
    const lease = await acquireLease(usb.mac, (request, parse) =>
      wait(
        new Promise(resolve => {
          onDhcp = frame => {
            const value = parse(frame);
            if (value) resolve(value);
          };
          send(request);
        }),
        'DHCP',
      ),
    );
    onDhcp = undefined;
    closed.signal.throwIfAborted();
    // Rebind on the dedicated USB link without dropping the active TCP session.
    // On expiry, the next discovery starts from scratch.
    const scheduleRebind = (seconds: number) => {
      clearTimeout(expiry);
      if (seconds === INFINITE_LEASE_SECONDS) return;
      const duration = Math.min(seconds * 1000, MAX_TIMER_MS);
      expiry = setTimeout(() => fail(new Error('Taurus DHCP lease expired')), duration);
      rebind = setTimeout(() => {
        const xid = newDhcpXid();
        onDhcp = frame => {
          const ack = parseLease(frame, usb.mac, xid, lease);
          if (!ack || ack.prefix !== lease.prefix) return;
          onDhcp = undefined;
          scheduleRebind(ack.seconds);
        };
        send(dhcpRequest(usb.mac, xid, lease, true));
      }, duration * DEFAULT_REBIND_FRACTION);
    };
    scheduleRebind(lease.seconds);
    const ip = `${lease.address}/${lease.prefix}`;
    worker = new Worker(workerFile, {
      workerData: { mac: usb.mac, ip, server: lease.server, serial },
    });
    worker.on('error', fail);
    worker.on('exit', () => fail(new Error('Taurus network stopped')));
    worker.on('message', (message: Reply) => {
      if (closing) return;
      if (message.frame) send(message.frame);
      else if (message.player) ready.resolve(message.player);
      else if (message.id) {
        pending.get(message.id)?.(message);
        pending.delete(message.id);
      }
    });
    heartbeat = setInterval(() => {
      if (!keepAlive) {
        keepAlive = usb.keepAlive();
        void keepAlive.catch(fail).finally(() => {
          keepAlive = undefined;
        });
      }
    }, 5000);
    const info = await wait(ready.promise, 'discovery', 5000);
    return {
      info,
      signal: closed.signal,
      ip,
      get closed() {
        return Boolean(closing);
      },
      close,
      openController: () => openSocket(5200),
      async connect() {
        const socket = await openSocket(info.tcpPort);
        try {
          // @novastar/taurus 0.4.2 forwards socket to tls.connect only for privacy=true.
          return await wait(
            TaurusClient.connect({ host: info.address, port: info.tcpPort, privacy: true, socket }),
            'TLS',
            5000,
          );
        } catch (error) {
          socket.destroy();
          throw error;
        }
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export type RndisSession = Awaited<ReturnType<typeof openRndisSession>>;
