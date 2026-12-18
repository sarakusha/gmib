import { describe, expect, it } from 'vitest';

import { isKioskHost, isKioskMode } from '../src/kioskMode';

describe('kiosk mode', () => {
  it.each([
    ['5.8.3', true, false],
    ['5.8.4', true, true],
    ['5.9.0', true, true],
    ['5.8.4', false, false],
    ['5.8.4', undefined, false],
    [undefined, undefined, false],
    [undefined, true, false],
    ['unknown', true, false],
  ] as const)(
    'checks the remote kiosk announcement for %s with flag %s',
    (version, kioskMode, expected) => {
      expect(isKioskHost({ host: 'remote', info: { version }, kioskMode })).toBe(expected);
    },
  );
  it('ignores a remote hint for the local desktop', () => {
    expect(isKioskHost({ host: 'localhost', kioskMode: true })).toBe(false);
  });

  it('is enabled by the command-line switch', () => {
    expect(isKioskMode(['/opt/gmib/gmib', '--kiosk-mode'], {})).toBe(true);
  });

  it('is enabled by the systemd-friendly environment variable', () => {
    expect(isKioskMode(['/opt/gmib/gmib'], { GMIB_KIOSK_MODE: '1' })).toBe(true);
    expect(isKioskMode(['/opt/gmib/gmib'], { GMIB_KIOSK_MODE: 'true' })).toBe(true);
  });

  it('is disabled by default', () => {
    expect(isKioskMode(['/opt/gmib/gmib'], {})).toBe(false);
  });
});
