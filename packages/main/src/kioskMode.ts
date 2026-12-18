import { supportsFeature } from '/@common/capabilities';
import type { GmibWindowParams } from '/@common/WindowParams';

type KioskEnvironment = Partial<Pick<NodeJS.ProcessEnv, 'GMIB_KIOSK_MODE'>>;

export const isKioskMode = (
  args: readonly string[] = process.argv,
  environment: KioskEnvironment = process.env,
): boolean =>
  args.includes('--kiosk-mode') ||
  environment.GMIB_KIOSK_MODE === '1' ||
  environment.GMIB_KIOSK_MODE === 'true';

const kioskMode = isKioskMode();

export const isKioskHost = (
  params: Pick<GmibWindowParams, 'host' | 'info' | 'kioskMode'>,
): boolean =>
  params.host === 'localhost'
    ? kioskMode
    : params.kioskMode === true && supportsFeature('kioskMode', params.info?.version, true);

export default kioskMode;
