import { createHash } from 'node:crypto';

import { decodeScreenConfig, encodeScreenConfig } from '@novastar/screen';
import type { TaurusClient, TaurusLedScreenConfiguration } from '@novastar/taurus';

import { MAX_CLASSIC_FILE_BYTES } from '/@common/classicConfiguration';
import type {
  ClassicTopologyInspection,
  ClassicTopologyState,
  ClassicTopologySummary,
} from '/@common/classicTopology';
import { taurusTopologyView } from '/@common/taurusConfiguration';

import { ClassicTopologyChangedError } from './classicTopology';
import { inspectTaurusScr, writeAndVerifyTaurusConfiguration } from './taurusScr';
import { taurusScrConfig } from './taurusScrExport';

type Layout = TaurusLedScreenConfiguration;
type Session = {
  client: TaurusClient;
  assertCurrent: () => void;
  getBackup: () => Layout | undefined;
  setBackup: (value: Layout | undefined) => void;
  updateDisplay: (value: Layout) => void;
};

export function summarizeTaurus(configuration: Layout): ClassicTopologySummary {
  const { screens } = taurusTopologyView(configuration);
  const targets = new Map(
    screens
      .flatMap(screen => screen.cabinets)
      .map(
        ({ sender, port, receivingCard }) =>
          [`${port}:${receivingCard}`, { sender, port, receivingCard }] as const,
      ),
  );
  return { screens, targets: [...targets.values()] };
}

// A Taurus login outlives each short TCP/5200 connection. Keep its configuration
// and rollback on the authenticated API, including when restoring OSCFG profiles.
export async function readTaurusLayout(session: Session) {
  const { client, assertCurrent, getBackup, setBackup, updateDisplay } = session;
  const read = async () => {
    assertCurrent();
    const layout = await client.getLedScreenConfiguration();
    assertCurrent();
    return layout;
  };
  const fingerprint = (layout: Layout) =>
    createHash('sha256')
      .update(JSON.stringify([layout, getBackup()]))
      .digest('hex');
  const current = await read();
  const backup = getBackup();
  const revision = fingerprint(current);
  const describe = (layout: Layout): ClassicTopologyState => {
    const saved = getBackup();
    return {
      current: summarizeTaurus(layout),
      revision: fingerprint(layout),
      backupAvailable: Boolean(saved),
      ...(saved ? { backup: { layout: summarizeTaurus(saved) } } : {}),
    };
  };
  const check = (expected: string) => {
    assertCurrent();
    if (expected !== revision) throw new ClassicTopologyChangedError();
  };
  const write = async (target: Layout, restore: boolean) => {
    assertCurrent();
    if (!restore && !backup) setBackup(current);
    const actual = await writeAndVerifyTaurusConfiguration(client, target);
    assertCurrent();
    if (restore) setBackup(undefined);
    updateDisplay(actual);
    return describe(actual);
  };
  const inspect = (bytes: Buffer, filename: string) =>
    inspectTaurusScr(filename, current, Boolean(backup), decodeScreenConfig(bytes));
  return {
    owner: client,
    state: describe(current),
    check,
    async recheck() {
      if (fingerprint(await read()) !== revision) throw new ClassicTopologyChangedError();
    },
    scr: () => taurusScrConfig(current),
    exportTopology(expected: string) {
      check(expected);
      const bytes = encodeScreenConfig(taurusScrConfig(current));
      if (!bytes.length || bytes.length > MAX_CLASSIC_FILE_BYTES)
        throw new RangeError('Недопустимый размер SCR');
      return { content: bytes.toString('base64') };
    },
    preview(bytes: Buffer, filename: string): ClassicTopologyInspection {
      const { target, warnings } = inspect(bytes, filename);
      return { target: summarizeTaurus(target), sourceRevision: revision, warnings };
    },
    apply(bytes: Buffer, filename: string, expected: string) {
      check(expected);
      return write(inspect(bytes, filename).target, false);
    },
    restore(expected: string) {
      check(expected);
      if (!backup) throw new Error('Нет сохранённой схемы Taurus');
      return write(backup, true);
    },
  };
}

export type TaurusLayout = Awaited<ReturnType<typeof readTaurusLayout>>;
