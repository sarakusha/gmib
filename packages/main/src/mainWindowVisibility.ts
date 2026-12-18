import type { LicenseRuntimeStatus } from '/@common/license';

type LocalWindowVisibility = {
  licenseStatus: LicenseRuntimeStatus;
  kiosk: boolean;
  previouslyActivated: boolean;
  autostart: boolean;
  hidden: boolean;
};

export const shouldShowLocalWindow = ({
  licenseStatus,
  kiosk,
  previouslyActivated,
  autostart,
  hidden,
}: LocalWindowVisibility): boolean =>
  kiosk
    ? licenseStatus === 'unlicensed' && !previouslyActivated
    : licenseStatus !== 'active' || (!autostart && !hidden);
