/* eslint-disable @typescript-eslint/no-explicit-any */
import type { DeviceId } from '@nibus/core';
import type { CabinetPosition, HWStatus } from '@novastar/screen';
import type { PayloadAction } from '@reduxjs/toolkit';
import propertyOf from 'lodash/propertyOf';
import type React from 'react';

import type { CabinetProgress } from './novastarPoll';
import type { TaurusScreenConfiguration } from './taurusConfiguration';
import type { SignedLicense } from './license';

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;

export function tuplify<T extends unknown[]>(...args: T): T {
  return args;
}

export const delay = (seconds: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, seconds * 1000);
  });

export function notEmpty<TValue>(value: TValue | null | undefined | void): value is TValue {
  return value !== null && value !== undefined;
}

export type AtLeastOne<T> = { [K in keyof T]: Pick<Required<T>, K> }[keyof T];

type Setter<S> = React.Dispatch<React.SetStateAction<S>>;
export const getStateAsync = <S>(setter: Setter<S>): Promise<S> =>
  new Promise<S>(resolve => {
    setter(prevState => {
      resolve(prevState);
      return prevState;
    });
  });

// export type AtLeastOne<T, U = { [K in keyof T]: Pick<T, K> }> = Partial<T> & U[keyof U];
export function getStatesAsync<S1, S2, S3, S4, S5, S6, S7, S8, S9, S10>(
  setter1: Setter<S1>,
  setter2: Setter<S2>,
  setter3: Setter<S3>,
  setter4: Setter<S4>,
  setter5: Setter<S5>,
  setter6: Setter<S6>,
  setter7: Setter<S7>,
  setter8: Setter<S8>,
  setter9: Setter<S9>,
  setter10: Setter<S10>,
): Promise<[S1, S2, S3, S4, S5, S6, S7, S8, S9, S10]>;
export function getStatesAsync<S1, S2, S3, S4, S5, S6, S7, S8, S9>(
  setter1: Setter<S1>,
  setter2: Setter<S2>,
  setter3: Setter<S3>,
  setter4: Setter<S4>,
  setter5: Setter<S5>,
  setter6: Setter<S6>,
  setter7: Setter<S7>,
  setter8: Setter<S8>,
  setter9: Setter<S9>,
): Promise<[S1, S2, S3, S4, S5, S6, S7, S8, S9]>;
export function getStatesAsync<S1, S2, S3, S4, S5, S6, S7, S8>(
  setter1: Setter<S1>,
  setter2: Setter<S2>,
  setter3: Setter<S3>,
  setter4: Setter<S4>,
  setter5: Setter<S5>,
  setter6: Setter<S6>,
  setter7: Setter<S7>,
  setter8: Setter<S8>,
): Promise<[S1, S2, S3, S4, S5, S6, S7, S8]>;
export function getStatesAsync<S1, S2, S3, S4, S5, S6, S7>(
  setter1: Setter<S1>,
  setter2: Setter<S2>,
  setter3: Setter<S3>,
  setter4: Setter<S4>,
  setter5: Setter<S5>,
  setter6: Setter<S6>,
  setter7: Setter<S7>,
): Promise<[S1, S2, S3, S4, S5, S6, S7]>;
export function getStatesAsync<S1, S2, S3, S4, S5, S6>(
  setter1: Setter<S1>,
  setter2: Setter<S2>,
  setter3: Setter<S3>,
  setter4: Setter<S4>,
  setter5: Setter<S5>,
  setter6: Setter<S6>,
): Promise<[S1, S2, S3, S4, S5, S6]>;
export function getStatesAsync<S1, S2, S3, S4, S5>(
  setter1: Setter<S1>,
  setter2: Setter<S2>,
  setter3: Setter<S3>,
  setter4: Setter<S4>,
  setter5: Setter<S5>,
): Promise<[S1, S2, S3, S4, S5]>;
export function getStatesAsync<S1, S2, S3, S4>(
  setter1: Setter<S1>,
  setter2: Setter<S2>,
  setter3: Setter<S3>,
  setter4: Setter<S4>,
): Promise<[S1, S2, S3, S4]>;
export function getStatesAsync<S1, S2, S3>(
  setter1: Setter<S1>,
  setter2: Setter<S2>,
  setter3: Setter<S3>,
): Promise<[S1, S2, S3]>;
export function getStatesAsync<S1, S2>(setter1: Setter<S1>, setter2: Setter<S2>): Promise<[S1, S2]>;
export function getStatesAsync<S>(setter1: Setter<S>): Promise<[S]>;
export function getStatesAsync(...setters: Setter<unknown>[]): Promise<unknown[]> {
  return Promise.all(setters.map(setter => getStateAsync(setter)));
}

export const toNumber = (value: string | number): number | undefined =>
  typeof value === 'string' && value.trim().length === 0 ? undefined : Number(value);

export type PropPayload<T, K extends keyof T = keyof T> = readonly [K, T[K]];
// export type PropertiesReducer<T> = React.Reducer<T, PropPayload<T> | [undefined, T]>;
export type PropertiesReducer<T> = React.Reducer<T, PropPayload<T>>;
export type PropPayloadAction<T, K extends keyof T = keyof T> = PayloadAction<PropPayload<T, K>>;

export function createPropsReducer<T extends Record<string, unknown>>(): PropertiesReducer<T> {
  return (state, [prop, value]) => ({
    ...state,
    [prop]: value,
  });
}

export type RemoteHost = {
  port: number;
  name: string;
  address: string;
  version: string;
  platform?: string;
  arch?: string;
  osVersion?: string;
};

/*
export const getParameterByName = (name: string): string | undefined => {
  const safeName = name.replace(/[[]/, '\\[').replace(/[\]]/, '\\]');
  const regex = new RegExp(`[?&]${name}=([^&#]*)`);
  const results = regex.exec(window.location.search);
  return results === null ? '' : decodeURIComponent(results[1].replace(/\+/g, ' '));
};
*/

export const getRemoteLabel = (port?: number, host?: string): string =>
  `${host ?? 'localhost'}:${port ?? 9001}`;

type FilterFlags<Base, Condition> = {
  [Key in keyof Base]: Base[Key] extends Condition ? Key : never;
};

export type FilterNames<Base, Condition> = FilterFlags<Base, Condition>[keyof Base];
export type SubType<Base, Condition> = Pick<Base, FilterNames<Base, Condition>>;
export type OmitType<Base, Condition> = Omit<Base, FilterNames<Base, Condition>>;

export type RequiredKeys<T> = {
  [K in keyof T]-?: {} extends { [P in K]: T[K] } ? never : K;
}[keyof T];
export type OptionalKeys<T> = {
  [K in keyof T]-?: {} extends { [P in K]: T[K] } ? K : never;
}[keyof T];
export type PickRequired<T> = Pick<T, RequiredKeys<T>>;
export type PickOptional<T> = Pick<T, OptionalKeys<T>>;
export type Nullable<T> = { [P in keyof T]: T[P] | null };

export type NullableOptional<T = any> = PickRequired<T> & Nullable<PickOptional<T>>;

export type WithRequiredProp<T, K extends keyof T> = Omit<T, K> & Required<Pick<T, K>>;

export const findById = <T extends { id: string | number }>(
  items: T[] | undefined,
  id: T['id'],
): T | undefined => items?.find(item => item.id === id);

const nameCountRegexp = /(?:(?:-([\d]+))?)?$/;
const nameCountFunc = (s: string, index: string): string => `-${(parseInt(index, 10) || 0) + 1}`;

export const incrementCounterString = (s: string): string =>
  s.replace(nameCountRegexp, nameCountFunc);

export const noop = (): void => {};

export type Writable<T> = { -readonly [P in keyof T]: T[P] };

export const toErrorMessage = (e: unknown): string => {
  if (e == null) return 'Unknown error';
  if (e instanceof Error) return e.message;

  switch (typeof e) {
    case 'string':
      return e;
    case 'number':
    case 'boolean':
    case 'bigint':
    case 'symbol':
      return String(e);
    default: {
      try {
        const json = JSON.stringify(e);
        if (json) return json;
      } catch {
        // Fall through to a stable object tag.
      }
      return Object.prototype.toString.call(e);
    }
  }
};

export function minmax(max: number, value: number): number;
export function minmax(min: number, max: number, value: number): number;
export function minmax(...args: number[]): number {
  const [min, max, value] = args.length === 2 ? [0, ...args] : args;
  return Math.max(min, Math.min(max, value));
}

export const getEnumValues = (numEnums: Record<string, number | string>): number[] =>
  Object.values(numEnums)
    .filter(value => Number.isInteger(value))
    .sort() as number[];

export const getEnumEntries = <Enum extends Record<string, number | string>>(
  numEnum: Enum,
): [keyof Enum, number][] =>
  getEnumValues(numEnum).map<[keyof Enum, number]>(value => [numEnum[value].toString(), value]);

export type VertexType = { x: number; y: number };

// Module temperature readout first appeared in 2.06b. The earlier 2.06 is a separate device.
export const supportsMinihostTelemetry = (mib: unknown): boolean =>
  mib === 'minihost_v2.06b' || mib === 'minihost3';

export enum Minihost3Selector {
  Temperature,
  Voltage1,
  Voltage2,
  Version,
  RedVertex,
  GreenVertex,
  BlueVertex,
}

export type Minihost3Info = {
  t?: number;
  v1?: number;
  v2?: number;
  MCU?: string;
  PLD?: string;
  redVertex?: VertexType;
  greenVertex?: VertexType;
  blueVertex?: VertexType;
};
export type Minihost2Info = {
  t?: number;
  ver?: string;
};

export const XMAX = 24;

export const YMAX = 32;

export type ValueStatus = 'succeeded' | 'failed' | 'pending';
export type ValueType = string | number | boolean | null;
export type ValueState<T extends ValueType = ValueType> = {
  status: ValueStatus;
  value: T;
  raw: T;
  error?: string;
};

// NiBUS exposes scalar properties. The diagnostics tab stores them in ValueState.
type MinihostDimension = ValueType | ValueState | undefined;

const readDimension = (property: MinihostDimension): number | undefined => {
  const value = typeof property === 'object' ? property?.value : property;
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
};

// Both Minihost 2.06b and 3 report max_modules_h and max_modules_v as unsigned bytes.
const MAX_MODULE_COUNT = 0xff;
export const moduleLimit = (property: MinihostDimension, fallback: number): number => {
  const limit = readDimension(property);
  return limit !== undefined && limit <= MAX_MODULE_COUNT ? limit : fallback;
};

export const calcMaxValue = (
  screen: MinihostDimension,
  module: MinihostDimension,
  max: number,
): number => {
  const size = readDimension(screen);
  const unit = readDimension(module);
  return size && unit ? Math.min(Math.ceil(size / unit), max) : max;
};

export const getMinihostGrid = (device: Record<string, MinihostDimension>) => {
  const maxColumns = moduleLimit(device.maxModulesH, XMAX);
  const maxRows = moduleLimit(device.maxModulesV, YMAX);
  return {
    columns: calcMaxValue(device.hres, device.moduleHres, maxColumns),
    rows: calcMaxValue(device.vres, device.moduleVres, maxRows),
    maxColumns,
    maxRows,
  };
};

export type IModuleInfo<T> = {
  x: number;
  y: number;
  info?: T;
  error?: string;
};

export type FinderOptions = {
  address?: string;
  type?: number;
  owners: DeviceId[];
};
export type CustomHost = {
  port: number;
  address: string;
  name?: string;
};
export type Aggregations = [maximum: number, average: number, median: number];
export type ScreenHealth = {
  aggregations: Aggregations;
  maxBrightness?: number;
  /** Local time of this screen's last successful poll. Older snapshots only timestamp the batch. */
  timestamp?: number;
};
export type Health = {
  screens: Record<string, ScreenHealth>;
  timestamp?: number;
};

export const getFreshScreenHealth = (
  health: Health,
  screenId: number,
  interval: number | undefined,
  now: number,
): ScreenHealth | undefined => {
  const screen = health.screens?.[screenId];
  const timestamp = screen?.timestamp ?? health.timestamp;
  return timestamp && interval && now - timestamp < 2 * interval * MINUTE ? screen : undefined;
};

export type LocalConfig = {
  hosts: CustomHost[];
  charonAddresses?: string[];
  autostart: boolean;
  exactWindowPlacement: boolean;
  linuxPreferSoftwareDecoding: boolean;
  health: Health;
  localGmibHidden: boolean;
  localPlayerTabs?: number[];
  kioskActivated?: boolean;
  salt?: string;
  verifier?: string;
  remoteAuth?: RemoteAuthCredentials;
  readonly identifier: string;
  unsafeMode?: boolean;
  announce?: string;
  iv?: string;
  pritunlUserId?: string;
  knock?: string;
  signedLicense?: SignedLicense;
  autoUpdate: boolean;
  playbackLogRetentionDays: number;
  taurusPasswords?: Record<string, string>;
  taurusConfigurationBackups?: Record<string, TaurusScreenConfiguration>;
  classicTopologyBackups?: Record<string, string>;
};

export type RemoteAuthCredentials = {
  salt: string;
  verifier: string;
  revision: number;
};

export type Modules = IModuleInfo<Minihost2Info | Minihost3Info>[];

export const getModuleTemperature = ({ info, error }: Modules[number]): number | undefined => {
  const temperature = info?.t;
  return error === undefined && Number.isFinite(temperature) ? temperature : undefined;
};

export type Telemetry<Options, Info> = {
  start(options: Options, cb?: React.Dispatch<React.SetStateAction<Info>>): Promise<Info>;
  cancel(): Promise<void>;
};

export type LoaderOptions = {
  xMin?: number;
  xMax?: number;
  yMin?: number;
  yMax?: number;
  selectors?: number[];
};
export type NibusTelemetry = {
  start(options: LoaderOptions, onModule?: (module: Modules[number]) => void): Promise<Modules>;
  cancel(): Promise<void>;
};
export type Status = ReturnType<HWStatus['toJSON']>;
export type CabinetInfo = CabinetPosition & {
  screen: number;
  modelId?: number;
  hardwareId?: number;
  status?: Status | null;
  mcuVersion?: string | null;
  fpgaVersion?: string | null;
  width?: number;
  height?: number;
  working?: boolean;
  temperature?: number | null;
  voltage?: number | null;
  remarksVersion?: string | null;
};

export enum NovastarSelector {
  Temperature,
  Voltage,
  MCU_Version,
  FPGA_Version,
  Model,
}

export type NovastarOptions = {
  onProgress?: (progress: CabinetProgress) => void;
  progress?: boolean;
  selectors: Set<NovastarSelector>;
};

export type NovastarTelemetry = Telemetry<NovastarOptions, CabinetInfo[]>;
export type TelemetryOpts = {
  timestamp: number;
  address: string;
  x: number;
  y: number;
  temperature: number;
};

export type SensorsData = {
  address: string;
  illuminance?: number;
  temperature?: number;
};

export const toHexId = (id: number): string => id.toString(16).toUpperCase().padStart(8, '0');

export const asyncSerial = <T, R>(
  input: ReadonlyArray<T>,
  action: (item: T, index: number) => Promise<R>,
): Promise<ReadonlyArray<R>> =>
  input.reduce<Promise<ReadonlyArray<R>>>(
    (acc, item, index) => acc.then(async res => [...res, await action(item, index)]),
    Promise.resolve<ReadonlyArray<R>>([]),
  );

export const reIPv4 = /^((25[0-5]|(2[0-4]|1\d|[1-9]|)\d)\.?\b){4}$/;

export const fixDefault = <T extends object>(impl: T): T =>
  'default' in impl ? (impl.default as T) : impl;

export const hashCode = (s: string): number =>
  s.split('').reduce((a, b) => {
    const h = (a << 5) - a + b.charCodeAt(0);
    return h & h;
  }, 0) >>> 0;

export type ReplaceNull<T> = {
  [Key in keyof T]: T[Key] | null extends T[Key] ? Exclude<T[Key], null> | undefined : T[Key];
};

export const replaceNull = <T extends object>(props: T) =>
  Object.fromEntries(
    Object.entries(props).map(([name, value]) => [name, value === null ? undefined : value]),
  ) as ReplaceNull<T>;

export function assertNever(x: never): never {
  throw new Error(`Unexpected object: ${x}`);
}

export default propertyOf;
