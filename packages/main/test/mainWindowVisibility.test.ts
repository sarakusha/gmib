import { describe, expect, it } from 'vitest';

import { shouldShowLocalWindow } from '../src/mainWindowVisibility';

describe('shouldShowLocalWindow', () => {
  it.each(['checking', 'migration-required', 'expired', 'disabled', 'invalid', 'active'] as const)(
    'never exposes management in kiosk state %s',
    licenseStatus => {
      expect(
        shouldShowLocalWindow({
          licenseStatus,
          kiosk: true,
          previouslyActivated: false,
          autostart: false,
          hidden: false,
        }),
      ).toBe(false);
    },
  );

  it.each([true, false])(
    'only shows first activation in a kiosk (previously activated: %s)',
    previouslyActivated => {
      expect(
        shouldShowLocalWindow({
          licenseStatus: 'unlicensed',
          kiosk: true,
          previouslyActivated,
          autostart: true,
          hidden: true,
        }),
      ).toBe(!previouslyActivated);
    },
  );

  it('keeps recovery visible on desktops even after prior kiosk activation', () => {
    expect(
      shouldShowLocalWindow({
        licenseStatus: 'expired',
        kiosk: false,
        previouslyActivated: true,
        autostart: true,
        hidden: true,
      }),
    ).toBe(true);
  });

  it('respects the saved startup visibility for an active desktop runtime', () => {
    expect(
      shouldShowLocalWindow({
        licenseStatus: 'active',
        kiosk: false,
        previouslyActivated: false,
        autostart: false,
        hidden: false,
      }),
    ).toBe(true);
    expect(
      shouldShowLocalWindow({
        licenseStatus: 'active',
        kiosk: false,
        previouslyActivated: false,
        autostart: true,
        hidden: false,
      }),
    ).toBe(false);
  });
});
