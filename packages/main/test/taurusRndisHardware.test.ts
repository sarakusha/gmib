import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

import { withTaurusController } from '../src/taurusController';
import { openRndisSession } from '../src/taurusRndis/session';

// Explicit hardware smoke test. Never run as part of unattended CI.
const serial = process.platform === 'darwin' && process.env.GMIB_TEST_RNDIS_SERIAL;
it.skipIf(!serial)(
  'discovers and reads a physical Taurus over USB only',
  async () => {
    if (!serial) return;
    const session = await openRndisSession(
      serial,
      new AbortController().signal,
      path.join(__dirname, '../public/taurus-network.mjs'),
    );
    try {
      const { info } = session;
      expect(info.sn).toBe(serial);
      console.log(
        'Taurus USB',
        info.productName,
        info.width,
        info.height,
        session.ip,
        info.address,
        info.tcpPort,
      );
      const client = await session.connect();
      try {
        const file = path.join(homedir(), 'Library/Application Support/gmib/gmib-local.json');
        const password = JSON.parse(readFileSync(file, 'utf8')).taurusPasswords?.[serial];
        if (!password) throw new Error('No saved password for the selected Taurus');
        const { logined } = await client.login({ sn: serial, password });
        expect(logined).toBe(true);
        const { ratio } = await client.getBrightness();
        const { screens } = await client.getLedScreenConfiguration();
        console.log('Authenticated. Brightness ratio', ratio, 'screens', screens.length);
        expect(Number.isFinite(ratio)).toBe(true);
        // One read on the same connection used for NCP. Never write a configuration.
        const hasSignal = await withTaurusController(session, client, controller =>
          controller.ReadHasDVISignalIn(),
        );
        expect(typeof hasSignal).toBe('boolean');
        console.log('TCP/5200 sender replied. DVI signal', hasSignal);
      } finally {
        client.close();
      }
    } finally {
      await session.close();
    }
  },
  30000,
);
