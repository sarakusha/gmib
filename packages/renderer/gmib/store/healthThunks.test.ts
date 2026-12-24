import type { DeviceId } from '@nibus/core';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MINUTE } from '/@common/helpers';

import configSlice, { setProtectionProp } from './configSlice';
import devicesSlice, { addDevice } from './devicesSlice';
import './healthThunks';
import listenerMiddleware from './listenerMiddleware';

vi.mock('/@common/remote', () => ({ isRemoteSession: false }));
vi.mock('./configThunks', () => ({ updateBrightness: () => vi.fn() }));
vi.mock('../api/screens', () => {
  const screen = { id: 1, addresses: ['1.2.3'] };
  return {
    default: { endpoints: { getScreens: { select: () => () => ({ data: [screen] }) } } },
    selectScreens: (screens: unknown[]) => screens,
    selectScreen: () => screen,
  };
});

describe('overheat protection', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    { temperatures: [62, 100], maximum: 100, average: 81, median: 81 },
    { temperatures: [62, 70, 100], maximum: 100, average: 77, median: 70 },
    { temperatures: [-5, -12, -3], maximum: -3, average: -7, median: -5 },
    { temperatures: [62.5, 90.5, 101.5, 5.5], maximum: 101.5, average: 65, median: 77 },
    { temperatures: [63.5], maximum: 63.5, average: 64, median: 63.5 },
  ])('aggregates $temperatures', async ({ temperatures, maximum, average, median }) => {
    vi.useFakeTimers();
    const set = vi.fn();
    vi.stubGlobal('config', { get: async () => ({ screens: {} }), set });
    const start = async () => temperatures.map(t => ({ info: { t } }));
    vi.stubGlobal('nibus', { telemetry: () => ({ start }) });
    const store = configureStore({
      reducer: { config: configSlice.reducer, devices: devicesSlice.reducer },
      middleware: getDefault => getDefault().prepend(listenerMiddleware.middleware),
    });
    store.dispatch(
      addDevice({
        id: 'minihost' as DeviceId,
        address: '1.2.3',
        mib: 'minihost3',
        connected: true,
        isEmptyAddress: false,
        props: {},
        isBusy: 0,
      }),
    );
    store.dispatch(setProtectionProp(['interval', 1]));
    store.dispatch(setProtectionProp(['enabled', true]));
    await vi.advanceTimersByTimeAsync(MINUTE);
    store.dispatch(setProtectionProp(['enabled', false]));

    expect(set).toHaveBeenCalledWith(
      'health',
      expect.objectContaining({
        screens: { 1: expect.objectContaining({ aggregations: [maximum, average, median] }) },
      }),
    );
  });
});
