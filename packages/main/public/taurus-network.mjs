// A stack per USB session. tcpip 0.4.1 keeps an internal timer with no dispose
// method. Ending this worker also reclaims the WASM heap and pending TCP opens.
import { parentPort, workerData } from 'node:worker_threads';
import { createStack } from 'tcpip';
import {
  encodeTaurusDiscoveryRequest,
  parseTaurusDiscoveryResponse,
  TAURUS_DISCOVERY_PORT,
  TAURUS_MANAGEMENT_PORT,
} from '@novastar/taurus';

const { mac, ip, server, serial } = workerData;
const stack = await createStack({ initializeLoopback: false });
const tap = await stack.interfaces.createTap({ mac, ip });
const input = tap.writable.getWriter();
const sockets = new Map();

async function discover() {
  const udp = await stack.udp.open();
  try {
    await udp.writable.getWriter().write({
      host: server,
      port: TAURUS_DISCOVERY_PORT,
      data: encodeTaurusDiscoveryRequest(),
    });
    for await (const { host, data } of udp) {
      if (host !== server) continue;
      const player = parseTaurusDiscoveryResponse(data, host);
      if (!player) continue;
      if (
        player.sn !== serial ||
        player.privacy !== true ||
        player.tcpPort !== TAURUS_MANAGEMENT_PORT
      )
        throw new Error('Unexpected Taurus serial, protocol or management port');
      return player;
    }
    throw new Error('Taurus discovery socket closed');
  } finally {
    await udp.close();
  }
}

async function serve({ frame, port, id, close }) {
  if (frame) return input.write(frame);
  if (close) {
    const socket = sockets.get(id);
    sockets.delete(id);
    await socket?.close().catch(() => undefined);
    return;
  }
  if (port !== TAURUS_MANAGEMENT_PORT && port !== 5200) throw new Error('Unsupported RNDIS port');
  const tcp = await stack.tcp.connect({ host: server, port });
  sockets.set(id, tcp);
  const { readable, writable } = tcp;
  parentPort.postMessage({ id, readable, writable }, [readable, writable]);
}

parentPort.on('message', message => void serve(message));
void tap.readable.pipeTo(
  new WritableStream({
    write: frame => parentPort.postMessage({ frame }),
  }),
);
parentPort.postMessage({ player: await discover() });
