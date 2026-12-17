import type { Socket } from 'node:net';

import { isCharonAddress } from '/@common/charon';

// A free bridge has no greeting. Let a quiet bus open without waiting for a
// frame, but keep filtering the first bytes even on a high-latency connection.
export function prepareCharon(
  socket: Socket,
  publish: () => void,
  busy: (owner?: string) => void,
): (data: Buffer) => boolean {
  let published = false;
  let greeting = '';
  let done = false;
  const ready = () => {
    if (published || socket.destroyed) return;
    published = true;
    publish();
  };
  let timer = setTimeout(ready, 500).unref();
  socket.once('close', () => clearTimeout(timer));
  const reject = (owner?: string) => {
    clearTimeout(timer);
    done = true;
    busy(owner);
    socket.destroy();
  };
  return data => {
    if (done) return !socket.destroyed;
    if (!greeting) {
      clearTimeout(timer);
      // Normal NiBUS frames start with 0x7e. Never interpret their payload.
      if (data[0] !== 0x42) {
        done = true;
        ready();
        return true;
      }
      timer = setTimeout(reject, 2000).unref();
    }
    // Charon 2.2 r2 sends at most "BUSY 255.255.255.255\r\n" before RST.
    greeting += data.subarray(0, 23).toString('latin1');
    const owner = /^BUSY ([0-9.]{7,15})\r\n$/.exec(greeting)?.[1];
    if (owner) reject(isCharonAddress(owner) ? owner : undefined);
    else if (
      greeting.length >= 22 ||
      (!'BUSY '.startsWith(greeting) && !/^BUSY [0-9.]{0,15}\r?$/.test(greeting))
    )
      reject();
    return false;
  };
}
