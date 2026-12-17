import { isIPv4, Socket } from 'node:net';
import type { MibDescription, PortArg } from '@nibus/core';
import { type Client, IPCClient } from '@nibus/core/ipc/Client';
import { loadDetection } from '@nibus/detection';
import type { NibusService } from '@nibus/service';
import debugFactory from 'debug';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:charon`);
const retryMs = 3000;

type Server = NibusService['server'];
export type NibusTarget = { host: string; port: number };

// Only a master's physical Charon port can be a target. A relay has a different
// preamble so even an in-flight connection cannot loop after a change of role.
function directPath({ portInfo, description }: PortArg): string | undefined {
  if (
    portInfo.category !== 'charon' ||
    description.category !== 'charon' ||
    description.mib !== 'charon'
  )
    return undefined;
  const { path } = portInfo;
  const match = /^Charon ([0-9.]+):9761$/.exec(path);
  return match && isIPv4(match[1]) ? path : undefined;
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
  private readonly available = new Map<string, string>();
  private readonly ports = new Map<string, RelayPort>();
  private readonly retries = new Map<string, NodeJS.Timeout>();
  private socket?: IPCClient;
  private retry?: NodeJS.Timeout;
  private timeout?: NodeJS.Timeout;

  constructor(
    private readonly server: Server,
    private readonly target: NibusTarget,
    private gateways: ReadonlySet<string>,
  ) {
    this.open();
  }

  select(names: ReadonlySet<string>): void {
    this.gateways = names;
    for (const path of [...this.ports.keys(), ...this.retries.keys()]) {
      const gateway = this.available.get(path);
      if (!gateway || !names.has(gateway)) this.remove(path);
    }
  }

  publish(): void {
    for (const [path, name] of this.available) {
      if (this.gateways.has(name)) this.add(path);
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
      if (!ready || !socket.isOnline)
        this.timeout = setTimeout(() => socket.destroy(), 10000).unref();
    };
    watch();
    client.on('online', watch);
    const remember = (info: PortArg) => {
      const path = directPath(info);
      const name = info.portInfo.device?.toLowerCase();
      if (path && name) this.available.set(path, name);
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
      const path = directPath(info);
      if (path) {
        this.available.delete(path);
        this.remove(path);
      }
    });
    socket.once('error', error => debug(`Master NiBUS: ${error.message}`));
    socket.once('close', () => {
      if (this.socket !== socket) return;
      this.close();
      this.retry = setTimeout(() => this.open(), retryMs).unref();
    });
  }

  private add(path: string): void {
    if (this.ports.has(path) || this.retries.has(path)) return;
    const description = loadDetection()?.mibCategories.charon;
    if (!description) return;
    const port = new RelayPort(path, this.target, description, () => {
      if (this.ports.get(path) !== port) return;
      this.remove(path);
      this.retries.set(
        path,
        setTimeout(() => {
          this.retries.delete(path);
          this.add(path);
        }, retryMs).unref(),
      );
    });
    const info = port.toJSON();
    if (this.server.ports[info.portInfo.path]) return;
    this.ports.set(path, port);
    this.server.ports[info.portInfo.path] = port;
    void this.server.broadcast('add', info).catch(error => debug('%s', error));
  }

  private remove(path: string): void {
    clearTimeout(this.retries.get(path));
    this.retries.delete(path);
    const port = this.ports.get(path);
    if (!port) return;
    this.ports.delete(path);
    const info = port.toJSON();
    if (this.server.ports[info.portInfo.path] === port) {
      delete this.server.ports[info.portInfo.path];
      void this.server.broadcast('remove', info).catch(error => debug('%s', error));
    }
    port.close();
  }

  close(): void {
    clearTimeout(this.retry);
    clearTimeout(this.timeout);
    this.socket?.destroy();
    this.socket = undefined;
    this.available.clear();
    for (const path of [...this.ports.keys(), ...this.retries.keys()]) this.remove(path);
  }
}
