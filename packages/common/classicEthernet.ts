import type { BitErrorProbe, ReceivingCardDiagnostic } from '@novastar/screen';

import type { ClassicCardTarget } from './classicReceivingCard';
import type { ClassicTopologySummary } from './classicTopology';

export type ClassicEthernetCard = {
  target: ClassicCardTarget;
  status: ReceivingCardDiagnostic['status']['outcome'];
  bitErrors?: BitErrorProbe;
};

export type ClassicEthernetReport = {
  revision?: string;
  cards: ClassicEthernetCard[];
  screens?: ClassicTopologySummary['screens'];
};

// MCTRL300 / 0x4621 returns ff 00 00 before counting starts. Other unknown markers
// have not been verified. A timeout alone is never a reason to clear the counter.
export const canStartMeasurement = ({ status, bitErrors }: ClassicEthernetCard) =>
  status === 'ok' &&
  (bitErrors?.outcome === 'ok' ||
    (bitErrors?.outcome === 'unavailable' && bitErrors.marker === 0xff));
