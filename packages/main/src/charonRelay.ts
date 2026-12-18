import { Socket } from 'node:net';
import type { MibDescription, PortArg } from '@nibus/core';
import { type Client, IPCClient } from '@nibus/core/ipc/Client';
import { loadDetection } from '@nibus/detection';
import type { NibusService } from '@nibus/service';
import debugFactory from 'debug';
import { isCharonAddress } from '/@common/charon';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:charon`);
const retryMs = 3000;

type Server = NibusService['server'];
export type NibusTarget = { host: string; port: number };

export const charonPath = (address: string): string => `Charon ${address}:9761`;

// Only a master's physical Charon port can be a target. A relay has a different
// preamble so even an in-flight connection cannot loop after a change of role.
function directAddress({ portInfo, description }: PortArg): string | undefined {
  if (
    portInfo.category !== 'charon' ||
    description.category !== 'charon' ||
    description.mib !== 'charon'
  )
    return undefined;
  const { path } = portInfo;
  const match = /^Charon ([0-9.]+):9761$/.exec(path);
  return match && isCharonAddress(match[1]) ? match[1] : undefined;
}

class RelayPort {
  private readonly clients = new Set<Socket>();

  constructor(
    readonly path: string,
    private readonly target: NibusTarget,
    private readonly description: MibDescription,
    private readonly disconnected: () => void,
  ) {}

  toJSON(): PortArg {
    return {
      portInfo: { path: this.path + ' [GMIB]', category: 'charon', vendorId: 0, productId: 0 },
      description: this.description,
    };
  }

  addConnection(client: Socket): void {
    // Each client has its own stream to the master's NiBUS decoder. Only the
    // master merges complete datagrams into the single connection to the gateway.
    const upstream = new Socket().connect(this.target.port, this.target.host);
    this.clients.add(client);
    const close = () => {
      this.clients.delete(client);
      upstream.destroy();
      client.destroy();
    };
    client.once('error', close);
    client.once('close', close);
    const lost = () => {
      // The local session needs another port announcement after a broken stream.
      if (this.clients.has(client) && !client.destroyed && !client.readableEnded)
        this.disconnected();
      close();
    };
    upstream.once('error', lost);
    upstream.once('end', lost);
    upstream.once('close', lost);
    upstream.setTimeout(5000, () => upstream.destroy());
    upstream.once('connect', () => {
      upstream.setTimeout(0);
      upstream.setNoDelay();
      upstream.pipe(client);
    });
    upstream.write(this.path);
    client.pipe(upstream);
  }

  close(): void {
    this.clients.forEach(client => client.destroy());
    this.clients.clear();
  }
}

/** Subscribe to the master's existing NiBUS port list, without starting a
 * NibusSession (which would probe unrelated serial devices on that computer). */
export class CharonRelay {
  private readonly available = new Set<string>();
  private readonly ports = new Map<string, RelayPort>();
  private readonly retries = new Map<string, NodeJS.Timeout>();
  private socket?: IPCClient;
  private retry?: NodeJS.Timeout;
  private timeout?: NodeJS.Timeout;
  private index = 0;

  constructor(
    private readonly server: Server,
    private readonly targets: readonly NibusTarget[],
    private gateways: ReadonlySet<string>,
    private readonly changed: (address: string, available: boolean) => void,
  ) {
    this.open();
  }

  get target(): NibusTarget {
    return this.targets[this.index];
  }

  addresses(): IterableIterator<string> {
    return this.ports.keys();
  }

  select(addresses: ReadonlySet<string>): void {
    this.gateways = addresses;
    for (const address of [...this.ports.keys(), ...this.retries.keys()]) {
      if (!this.available.has(address) || !addresses.has(address)) this.remove(address);
    }
  }

  publish(): void {
    for (const address of this.available) {
      if (this.gateways.has(address)) this.add(address);
    }
  }

  private open(): void {
    const socket = IPCClient.connect(this.target);
    this.socket = socket;
    const client: Client = socket;
    // The client sends its own ping. Allow brief stalls and require an
    // initial list before publishing any incremental changes.
    let ready = false;
    const watch = () => {
      if (this.socket !== socket) return;
      clearTimeout(this.timeout);
      if (!ready || !socket.isOnline) {
        const timeout = !ready && this.targets.length > 1 ? 2500 : 10000;
        this.timeout = setTimeout(() => socket.destroy(), timeout).unref();
      }
    };
    watch();
    client.on('online', watch);
    const remember = (info: PortArg) => {
      const address = directAddress(info);
      if (address) this.available.add(address);
    };
    client.on('ports', ports => {
      if (this.socket !== socket) return;
      this.available.clear();
      ports.forEach(remember);
      this.select(this.gateways);
      this.publish();
      ready = true;
      watch();
    });
    client.on('add', info => {
      if (!ready || this.socket !== socket) return;
      remember(info);
      this.select(this.gateways);
      this.publish();
    });
    client.on('remove', info => {
      if (!ready || this.socket !== socket) return;
      const address = directAddress(info);
      if (address) {
        this.available.delete(address);
        this.remove(address);
      }
    });
    socket.once('error', error => debug('Master NiBUS %s: %s', this.target.host, error.message));
    socket.once('close', () => {
      if (this.socket !== socket) return;
      this.close();
      // Retry a known working interface first. If it cannot supply a port
      // list, try the remaining addresses before waiting for another round.
      if (!ready) this.index = (this.index + 1) % this.targets.length;
      this.retry = setTimeout(() => this.open(), ready || !this.index ? retryMs : 0).unref();
    });
  }

  private add(address: string): void {
    if (this.ports.has(address) || this.retries.has(address)) return;
    const description = loadDetection()?.mibCategories.charon;
    if (!description) return;
    const port = new RelayPort(charonPath(address), this.target, description, () => {
      if (this.ports.get(address) !== port) return;
      this.remove(address);
      this.retries.set(
        address,
        setTimeout(() => {
          this.retries.delete(address);
          this.add(address);
        }, retryMs).unref(),
      );
    });
    const info = port.toJSON();
    if (this.server.ports[info.portInfo.path]) return;
    this.ports.set(address, port);
    this.server.ports[info.portInfo.path] = port;
    void this.server.broadcast('add', info).catch(error => debug('%s', error));
    this.changed(address, true);
  }

  private remove(address: string): void {
    clearTimeout(this.retries.get(address));
    this.retries.delete(address);
    const port = this.ports.get(address);
    if (!port) return;
    this.ports.delete(address);
    const info = port.toJSON();
    if (this.server.ports[info.portInfo.path] === port) {
      delete this.server.ports[info.portInfo.path];
      void this.server.broadcast('remove', info).catch(error => debug('%s', error));
    }
    port.close();
    this.changed(address, false);
  }

  close(): void {
    clearTimeout(this.retry);
    clearTimeout(this.timeout);
    this.socket?.destroy();
    this.socket = undefined;
    this.available.clear();
    for (const address of [...this.ports.keys(), ...this.retries.keys()]) this.remove(address);
  }
}
