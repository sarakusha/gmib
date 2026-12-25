import type { DeviceId } from '@nibus/core';
import { configureStore } from '@reduxjs/toolkit';
import type { OptionsObject } from 'notistack';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import flasherSlice, { enqueueSnackbar } from '../store/flasherSlice';
import listenerMiddleware from '../store/listenerMiddleware';
import FirmwareTab from './FirmwareTab';

const mock = vi.hoisted(() => ({
  flash: vi.fn(),
  enqueueSnackbar: vi.fn<(message: string, options: OptionsObject) => void>(),
  closeSnackbar: vi.fn(),
  open: vi.fn(),
}));
vi.mock('notistack', () => ({ useSnackbar: () => mock }));
vi.mock('../store', () => ({
  useSelector: (selector: () => unknown) => selector(),
  useDevice: () => ({ address: '1.2.3', isBusy: 0 }),
}));
vi.mock('../store/selectors', () => ({
  selectProgress: () => 0,
  selectFlashing: () => false,
  selectProps: () => ({}),
  selectOverheatProtection: () => ({ enabled: false }),
  selectAutobrightness: () => false,
  selectCurrentDevice: () => ({ isBusy: 0 }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('offers a retry only for the originating device and uses module zero independently of the notification key', async () => {
  const store = configureStore({
    reducer: flasherSlice.reducer,
    middleware: getDefault => getDefault().prepend(listenerMiddleware.middleware),
  });
  const first = 'first' as DeviceId;
  const second = 'second' as DeviceId;
  const container = document.createElement('div');
  const root = createRoot(container);
  vi.stubGlobal('nibus', { flash: mock.flash });
  mock.flash.mockResolvedValue(undefined);
  try {
    act(() =>
      root.render(
        <>
          <FirmwareTab id={first} selected />
          <FirmwareTab id={second} />
        </>,
      ),
    );
    const message = 'Модуль (0, 0): Ошибка флэш-памяти';
    store.dispatch(
      enqueueSnackbar({
        id: first,
        kind: 'rbf',
        filename: 'module.rbf',
        moduleSelect: 0,
        message,
        options: { key: 'flash-first-error-0', variant: 'error' },
      }),
    );
    expect(mock.enqueueSnackbar).toHaveBeenCalledTimes(1);
    const [text, { action }] = mock.enqueueSnackbar.mock.calls[0];
    expect(text).toBe(message);
    if (typeof action !== 'function') throw new Error('Missing retry action');
    act(() =>
      root.render(
        <>
          <FirmwareTab id={first} selected />
          <FirmwareTab id={second} />
          {action('flash-first-error-0')}
        </>,
      ),
    );
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[title="Повторить"]')!.click();
      await Promise.resolve();
    });
    expect(mock.flash).toHaveBeenCalledExactlyOnceWith(first, 'rbf', 'module.rbf', 0);
    expect(mock.closeSnackbar).toHaveBeenCalledWith('flash-first-error-0');
  } finally {
    act(() => root.unmount());
  }
});
