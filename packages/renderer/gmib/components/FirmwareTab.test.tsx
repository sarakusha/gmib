import type { DeviceId } from '@nibus/core';
import { configureStore } from '@reduxjs/toolkit';
import type { OptionsObject } from 'notistack';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import flasherSlice, { enqueueSnackbar } from '../store/flasherSlice';
import listenerMiddleware from '../store/listenerMiddleware';
import FirmwareTab from './FirmwareTab';
import FlashUpgrade from './FlashUpgrade';

const mock = vi.hoisted(() => ({
  flash: vi.fn(),
  enqueueSnackbar: vi.fn<(message: string, options: OptionsObject) => void>(),
  closeSnackbar: vi.fn(),
  open: vi.fn(),
  current: 'first',
}));
vi.mock('notistack', () => ({ useSnackbar: () => mock }));
vi.mock('../store', () => ({
  useSelector: (selector: () => unknown) => selector(),
  useDevice: () => ({ address: '1.2.3', isBusy: 0, connected: true }),
}));
vi.mock('../store/selectors', () => ({
  selectProgress: () => 0,
  selectFlashing: () => false,
  selectProps: () => ({}),
  selectOverheatProtection: () => ({ enabled: false }),
  selectAutobrightness: () => false,
  selectCurrentDeviceId: () => mock.current,
  selectCurrentDevice: () => ({
    isBusy: 0,
    connected: true,
    props: { maxModulesH: { value: 40 } },
  }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  mock.current = 'first';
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
    mock.current = 'second';
    const renderRetry = () =>
      act(() =>
        root.render(
          <>
            <FirmwareTab id={first} selected />
            <FirmwareTab id={second} />
            {action('flash-first-error-0')}
          </>,
        ),
      );
    renderRetry();
    expect(container.querySelector<HTMLButtonElement>('[title="Повторить"]')!.disabled).toBe(true);
    mock.current = 'first';
    renderRetry();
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

it('requires explicit group selection, validates both axes and never wraps the target byte', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  mock.open.mockReturnValue(['/test.rbf']);
  vi.stubGlobal('dialogs', { showOpenDialogSync: mock.open });
  const button = (label: string) =>
    Array.from(container.querySelectorAll('button')).find(node => node.textContent === label)!;
  const input = (index: number, value: string) => {
    act(() => {
      const field = container.querySelectorAll<HTMLInputElement>('input[type=number]')[index];
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  try {
    act(() => root.render(<FlashUpgrade kind="rbf" onFlash={mock.flash} />));
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="upgrade-rbf"]')!.click());
    input(0, '39');
    input(1, '3');
    act(() => button('Прошить').click());
    expect(mock.flash).toHaveBeenLastCalledWith('rbf', '/test.rbf', 0x2703);
    for (const invalid of ['-1', '1.5', '255', '256', '']) {
      input(1, invalid);
      expect(button('Прошить').disabled).toBe(true);
      expect(button('Сброс').disabled).toBe(true);
    }
    input(1, '0');
    input(0, '40');
    expect(button('Прошить').disabled).toBe(true);
    input(0, '0');
    act(() => container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1].click());
    act(() => button('Прошить').click());
    expect(mock.flash).toHaveBeenLastCalledWith('rbf', '/test.rbf', 0x00ff);
    act(() => container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1].click());
    act(() => button('Сброс').click());
    expect(mock.flash).toHaveBeenLastCalledWith(false, undefined, 0);
    act(() => root.render(<FlashUpgrade kind="mcu" onFlash={mock.flash} />));
    expect(button('Сброс')).toBeUndefined();
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
