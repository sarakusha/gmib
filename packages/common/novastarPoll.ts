import type { CabinetInfo } from './helpers';
import { classicCardKey } from './classicReceivingCard';

export const cabinetAddress = ({
  sender,
  port,
  card,
}: Pick<CabinetInfo, 'sender' | 'port' | 'card'>) =>
  classicCardKey({ sender, port, receivingCard: card });

// The layout comes first. Taurus can fill in all monitor values before reading model IDs.
export type CabinetProgress = { layout: CabinetInfo[] } | { current: string };
export type CabinetPreview = { layout: CabinetInfo[]; current?: string };
