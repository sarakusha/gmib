import type { ClassicConfigurationDevice } from './classicConfiguration';
import type { ClassicEthernetCard } from './classicEthernet';
import type { CabinetProgress } from './novastarPoll';
import type { CabinetInfo } from './helpers';
import type { ClassicCardTarget } from './classicReceivingCard';

export type ScreenCheckPort = {
  sender: number;
  port: number;
  expectedCards: number;
  respondingCards: number;
  suspectedBreak?: { after: number; firstMissing: number };
  bitErrors: readonly { receivingCard: number; delta?: number }[];
};

export type ScreenCheckSummary = {
  senders: number;
  respondingSenders: number;
  expectedCards: number;
  respondingCards: number;
  cardsWithNewErrors: number;
  ports: readonly ScreenCheckPort[];
};

export type ScreenCheckCabinet = ClassicCardTarget & {
  left: number;
  top: number;
  column: number;
  row: number;
  width: number;
  height: number;
};

export type ScanUpdate =
  | CabinetProgress
  | {
      key: string;
      fields: Partial<CabinetInfo>;
      ethernet?: ClassicEthernetCard;
    };

export type ScanFrame = ScanUpdate | { report: ScreenCheckReport } | { message: string };

export type ScreenScanRequest = ClassicConfigurationDevice & { selectors: number[] };
export type ScreenCheckReport = {
  cards: ClassicEthernetCard[];
  screens: CabinetInfo[][];
  /** The local NovaStar library supports a shared hold and per-card restoration. */
  groupTestAvailable?: boolean;
  revision?: string;
  scanId: string;
  summary: ScreenCheckSummary;
};

export type ScreenCheckOperation = ClassicConfigurationDevice & { operationId: string };
export type CabinetTestRequest = ScreenCheckOperation & {
  scanId: string;
  /** Only a key from the most recent scan is accepted. */
  card: string;
  /** Apply each step to all responding cards on this zero-based screen containing card. */
  groupScreen?: number;
  pattern: 'identify' | 'rgb' | 'lines';
};

export type CabinetTestResult = { stopped: boolean };
