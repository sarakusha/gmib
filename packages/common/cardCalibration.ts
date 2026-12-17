import type { ScreenConfigurator } from '@novastar/screen';

import type { ClassicConfigurationDevice } from './classicConfiguration';
import type { ClassicCardTarget } from './classicReceivingCard';

export type CalibrationCard = Awaited<
  ReturnType<ScreenConfigurator['inspectReceivingCardCalibration']>
>;

export type CardCalibrationRequest = ClassicConfigurationDevice & {
  expectedRevision: string;
  targets: ClassicCardTarget[];
} & (
    | { stage: 'check' }
    | { stage: 'load'; token: string }
    | { stage: 'save'; token: string; confirmSave: true }
  );

export interface CardCalibrationResult {
  stage: CardCalibrationRequest['stage'];
  cards: CalibrationCard[];
  /** A one-use authorization for the next stage. Missing after a failed check or save. */
  token?: string;
}
