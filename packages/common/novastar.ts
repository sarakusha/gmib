import type { ChipTypeEnum } from '@novastar/native/ChipType';
import type { TestModeEnum } from '@novastar/native/TestMode';
import type { BrightnessRGBV, DeviceInfo, LEDDisplayInfo } from '@novastar/screen';
import type { ClassicCardProgress } from './classicReceivingCard';

import type { TaurusFirmwareProgress, TaurusNcpProgress } from './taurusConfiguration';

export type ScreenId = {
  path: string;
  screen: number;
};

// MasterBrowser prefixes local serial and native USB paths with a slash.
// The old host/COM bridge and network addresses must never become USB targets.
export const isLocalUsbPath = (path: unknown): path is string =>
  typeof path === 'string' &&
  path.startsWith('/') &&
  path.length > 1 &&
  !path.startsWith('//') &&
  !/[\r\n\0]/.test(path);

export const isUsbControllerList = (paths: unknown): paths is string[] =>
  Array.isArray(paths) && paths.every(isLocalUsbPath) && new Set(paths).size === paths.length;

export const TAURUS_PATH_PREFIX = 'taurus:';
export const TAURUS_ALL_PATH = `${TAURUS_PATH_PREFIX}*`;
export const TAURUS_MIN_SERIAL_SUFFIX_LENGTH = 4;
export const isTaurusPath = (path: string): boolean => path.startsWith(TAURUS_PATH_PREFIX);
export const getTaurusPath = (serialNumber: string): string =>
  `${TAURUS_PATH_PREFIX}${serialNumber}`;

export const matchesTaurusSerial = (path: string, serialNumber: string): boolean => {
  if (!isTaurusPath(path) || path === TAURUS_ALL_PATH) return false;
  const selector = path.slice(TAURUS_PATH_PREFIX.length).toLowerCase();
  const serial = serialNumber.toLowerCase();
  if (selector.length < TAURUS_MIN_SERIAL_SUFFIX_LENGTH || selector.length > serial.length) {
    return false;
  }
  return selector.length < serial.length ? serial.endsWith(selector) : serial === selector;
};

export const getMatchingTaurusSerials = (
  path: string,
  serialNumbers: Iterable<string>,
): string[] => {
  const serials = [...serialNumbers];
  const selector = path.slice(TAURUS_PATH_PREFIX.length).toLowerCase();
  const exact = serials.filter(serialNumber => serialNumber.toLowerCase() === selector);
  return exact.length > 0
    ? exact
    : serials.filter(serialNumber => matchesTaurusSerial(path, serialNumber));
};

export type Screen = {
  info: LEDDisplayInfo;
  mode?: TestModeEnum | null;
  rgbv?: BrightnessRGBV | null;
  gamma?: number | null;
  chipType?: ChipTypeEnum | null;
};

export type TaurusDisplayMode = 'internal' | 'hdmi' | 'hdmiPreferred' | 'scheduled';
export type TaurusVideoSourceName = 'internal' | 'hdmi';

export type Novastar = {
  path: string;
  hasDVISignalIn?: boolean;
  info?: Readonly<DeviceInfo>;
  screens?: ReadonlyArray<Screen>;
  isBusy: boolean;
  connected: boolean;
  /** Last acknowledged cabinet mapping command on the current connection. */
  mappingEnabled?: boolean | null;
  /** Identifies the current classic controller connection for configuration operations. */
  configurationId?: string;
  cardProgress?: ClassicCardProgress | null;
  error?: string;
  isSerial?: boolean;
  /** Local controller with an installed cabinet-test API. */
  screenCheckAvailable?: boolean;
  taurus?: {
    address: string;
    port: number;
    aliasName: string;
    productName: string;
    serialNumber: string;
    platform: string;
    width: number;
    height: number;
    authenticated: boolean;
    /** Bound to the current authenticated TCP session. Only used for Ethernet diagnostics. */
    ethernetConnectionId?: string;
    passwordRequired: boolean;
    brightness?: number;
    illuminance?: number;
    displayMode?: TaurusDisplayMode;
    currentVideoSource?: TaurusVideoSourceName;
    firmwareProgress?: TaurusFirmwareProgress;
    ncpProgress?: TaurusNcpProgress;
  };
};
