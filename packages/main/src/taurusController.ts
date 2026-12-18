import { connect } from 'node:net';
import type { RndisSession } from './taurusRndis/session';

import { Connection } from '@novastar/codec';
import { ScreenConfigurator } from '@novastar/screen';
import type { TaurusClient } from '@novastar/taurus';

// TCP/5200 is available through the player's separate authenticated Taurus session.
export async function withTaurusController<T>(
  host: string | RndisSession,
  client: TaurusClient,
  run: (controller: ScreenConfigurator) => Promise<T>,
): Promise<T> {
  const socket =
    typeof host === 'string' ? connect({ host, port: 5200 }) : await host.openController();
  try {
    if (typeof host === 'string')
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          socket.destroy();
          reject(new Error('Taurus TCP/5200 connection timed out'));
        }, 5000);
        const done = (error?: Error) => {
          clearTimeout(timeout);
          socket.off('error', done);
          if (error) reject(error);
          else resolve();
        };
        socket.once('error', done);
        socket.once('connect', () => done());
      });
    const connection = new Connection(socket, { timeout: 5000, maxLength: 512 });
    const controller = new ScreenConfigurator(connection);
    let pingPending = false;
    const heartbeat = setInterval(() => {
      if (pingPending) return;
      pingPending = true;
      void client
        .getBrightness()
        .catch(() => connection.close())
        .finally(() => {
          pingPending = false;
        });
    }, 5000);
    try {
      return await run(controller);
    } finally {
      clearInterval(heartbeat);
      connection.close();
    }
  } finally {
    if (!socket.destroyed) socket.destroy();
  }
}
