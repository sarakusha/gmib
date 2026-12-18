import { configureStore } from '@reduxjs/toolkit';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import configSlice from '../store/configSlice';
import '../store/configThunks';
import listenerMiddleware from '../store/listenerMiddleware';
import sensorsSlice from '../store/sensorsSlice';
import Autobrightness from './Autobrightness';

const host = vi.hoisted(() => ({
  isRemoteSession: true,
  version: undefined as string | undefined,
}));
vi.mock('/@common/remote', () => host);
vi.mock('../store', () => import('react-redux'));
vi.mock('../api/novastar', () => ({
  default: { endpoints: { getNovastars: { select: vi.fn() } } },
}));
vi.mock('../api/screens', () => ({ default: { endpoints: { getScreens: { select: vi.fn() } } } }));
vi.mock('../providers/ToolbarProvider', () => ({ useToolbar: () => [null, vi.fn()] }));
vi.mock('./AutobrightnessToolbar', () => ({ default: () => null }));
vi.mock('./Brightness', () => ({ default: () => null }));
vi.mock('./Highcharts', () => ({ default: { defaultOptions: {} } }));
vi.mock('@highcharts/react', () => ({ Chart: () => null }));

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const sendConfig = vi.fn();
vi.stubGlobal('nibus', { sendConfig });
afterAll(() => vi.unstubAllGlobals());

describe('NovaStar master priority', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const field = () =>
    container.querySelector<HTMLInputElement>('input[name="novastarMasterPriority"]');
  const toggleNetwork = () =>
    act(() => container.querySelector<HTMLInputElement>('input[name="disableNet"]')!.click());
  const type = (text: string) => {
    const input = field()!;
    act(() => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const press = (key: string) =>
    act(() => {
      field()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });

  beforeEach(() => {
    host.isRemoteSession = true;
    host.version = undefined;
    sendConfig.mockClear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render(version?: string, novastarMasterPriority = 0) {
    const store = configureStore({
      reducer: {
        config: configSlice.reducer,
        sensors: sensorsSlice.reducer,
        current: () => ({ tab: 'autobrightness', device: 'existing' }),
      },
      preloadedState: {
        config: { ...configSlice.getInitialState(), version, novastarMasterPriority },
      },
      middleware: getDefault => getDefault().prepend(listenerMiddleware.middleware),
    });
    act(() =>
      root.render(
        <Provider store={store}>
          <Autobrightness />
        </Provider>,
      ),
    );
  }

  it.each([
    [undefined, false],
    ['unknown', false],
    ['5.8.1', false],
    ['5.8.2', true],
    ['5.9.0', true],
  ])('gates the input and full configuration for remote %s', (version, supported) => {
    render(version, 27);
    expect(field()?.value).toBe(supported ? '27' : undefined);
    toggleNetwork();
    expect(field()).toBeNull();
    expect(sendConfig).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ disableNet: true }),
    );
    if (supported) expect(sendConfig.mock.calls[0][0]).toHaveProperty('novastarMasterPriority', 27);
    else expect(sendConfig.mock.calls[0][0]).not.toHaveProperty('novastarMasterPriority');
  });

  it('uses the remote connection version until the session reports a version', () => {
    host.version = '5.8.2';
    render();
    expect(field()?.value).toBe('0');
    type('45');
    act(() => field()!.blur());
    expect(sendConfig).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ novastarMasterPriority: 45 }),
    );
  });

  it('commits only on Enter or blur locally and keeps the value when networking is disabled', () => {
    host.isRemoteSession = false;
    render('5.8.1');
    expect(container.textContent).toContain('Приоритет мастера NovaStar');
    expect(field()?.value).toBe('0');
    type('1');
    type('10');
    type('100');
    expect(sendConfig).not.toHaveBeenCalled();
    press('Enter');
    act(() => field()!.blur());
    expect(sendConfig).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ novastarMasterPriority: 100 }),
    );
    toggleNetwork();
    expect(field()).toBeNull();
    toggleNetwork();
    expect(field()?.value).toBe('100');
    type('0');
    act(() => field()!.blur());
    expect(sendConfig).toHaveBeenLastCalledWith(
      expect.objectContaining({ novastarMasterPriority: 0 }),
    );
  });

  it('restores the saved value after invalid input, clearing, cancelling or entering the same value', () => {
    render('5.8.2', 17);
    for (const draft of ['', '-1', '101', '2.5']) {
      type(draft);
      expect(field()?.getAttribute('aria-invalid')).toBe('true');
      act(() => field()!.blur());
      expect(field()?.value).toBe('17');
    }
    type('50');
    press('Escape');
    expect(field()?.value).toBe('17');
    type('17');
    press('Enter');
    expect(sendConfig).not.toHaveBeenCalled();
  });
});
