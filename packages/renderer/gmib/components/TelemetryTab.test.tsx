import type { DeviceId } from '@nibus/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import type { Modules } from '/@common/helpers';
import TelemetryTab from './TelemetryTab';

const mock = vi.hoisted(() => ({
  id: '1.2.3' as DeviceId,
  setToolbar: vi.fn<
    (
      toolbar: React.ReactElement<{
        start: () => void;
        cancel: () => void;
        loading: boolean;
      }> | null,
    ) => void
  >(),
  start: vi.fn(),
  notify: vi.fn(),
  props: {
    dirh: { value: true },
    hres: { value: 65 },
    vres: { value: 33 },
    moduleHres: { value: 32 },
    moduleVres: { value: 32 },
    maxModulesH: { value: 32 },
    maxModulesV: { value: 40 },
  },
}));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: mock.notify }) }));
vi.mock('../providers/ToolbarProvider', () => ({ useToolbar: () => [null, mock.setToolbar] }));
vi.mock('../store/selectors', () => ({
  selectCurrentTab: () => 'devices',
  selectCurrentDeviceId: () => mock.id,
}));
vi.mock('../store', () => ({
  useSelector: (selector: () => unknown) => selector(),
  useDevice: () => ({ mib: 'minihost3', props: mock.props }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('releases the toolbar after a failed poll and allows another start', async () => {
  const first = Promise.withResolvers<void>();
  const cancel = vi.fn().mockRejectedValue(new Error('cancel failed'));
  const log = vi.fn();
  mock.start.mockReturnValueOnce(first.promise).mockResolvedValueOnce([]);
  vi.stubGlobal('log', log);
  vi.stubGlobal('nibus', { telemetry: () => ({ start: mock.start, cancel }) });
  const root = createRoot(document.createElement('div'));
  const toolbar = () => mock.setToolbar.mock.lastCall![0]!.props;
  try {
    act(() => root.render(<TelemetryTab id={mock.id} selected />));
    act(() => toolbar().start());
    expect(toolbar().loading).toBe(true);
    await act(async () => {
      toolbar().cancel();
      await Promise.resolve();
    });
    expect(mock.notify).toHaveBeenCalledWith('Не удалось отменить опрос', { variant: 'error' });
    expect(toolbar().loading).toBe(true);
    await act(async () => {
      first.reject(new Error('upload failed'));
      await Promise.resolve();
    });
    expect(toolbar().loading).toBe(false);
    expect(mock.notify).toHaveBeenCalledWith('Не удалось опросить модули', { variant: 'error' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining(mock.id), 'upload failed');
    await act(async () => {
      toolbar().start();
      await Promise.resolve();
    });
    expect(mock.start).toHaveBeenCalledTimes(2);
    expect(toolbar().loading).toBe(false);
    expect(mock.notify).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
  }
});

it('uses both device limits and preserves a manual range when properties refresh', async () => {
  vi.stubGlobal('nibus', { telemetry: () => ({ start: mock.start }) });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (selected: boolean) =>
    act(() => root.render(<TelemetryTab id={mock.id} selected={selected} />));
  try {
    render(true);
    const inputs = Array.from(container.querySelectorAll<HTMLInputElement>('input[type=range]'));
    expect(inputs.map(input => [input.valueAsNumber, Number(input.max)])).toEqual([
      [0, 31],
      [2, 31],
      [0, 39],
      [1, 39],
    ]);
    act(() => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(inputs[0], '1');
      inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
      setValue.call(inputs[1], '4');
      inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
      setValue.call(inputs[2], '1');
      inputs[2].dispatchEvent(new Event('input', { bubbles: true }));
      setValue.call(inputs[3], '39');
      inputs[3].dispatchEvent(new Event('input', { bubbles: true }));
    });
    render(false);
    mock.props.hres = { value: 65 };
    mock.props.maxModulesV = { value: 40 };
    render(true);
    mock.start.mockImplementationOnce((_, publish: (module: Modules[number]) => void) => {
      publish({ x: 4, y: 1, info: { t: 28 } });
      return Promise.resolve([]);
    });
    await act(async () => {
      mock.setToolbar.mock.lastCall![0]!.props.start();
      await Promise.resolve();
    });
    expect(mock.start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ xMin: 1, xMax: 4, yMin: 1, yMax: 39 }),
      expect.any(Function),
    );
    expect(container.querySelectorAll('[aria-label^="Модуль "]')).toHaveLength(4 * 39);
    expect(container.querySelector('[aria-label="Модуль 4, 1"]')?.textContent).toContain('28');
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it('fills inverted cells in place and keeps partial results after stopping and restarting', async () => {
  const first = Promise.withResolvers<Modules>();
  const second = Promise.withResolvers<Modules>();
  mock.start.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const cancel = vi.fn(() => {
    first.resolve([]);
    return Promise.resolve();
  });
  vi.stubGlobal('nibus', { telemetry: () => ({ start: mock.start, cancel }) });
  const container = document.createElement('div');
  const root = createRoot(container);
  const toolbar = () => mock.setToolbar.mock.lastCall![0]!.props;
  const cell = (x: number, y: number) =>
    container.querySelector(`[aria-label="Модуль ${x}, ${y}"]`)!;
  const current = () => container.querySelector('[aria-current=true]');
  const status = () => container.querySelector('[role=status]')?.textContent;
  try {
    act(() => root.render(<TelemetryTab id={mock.id} selected />));
    act(() => toolbar().start());
    const publish = mock.start.mock.lastCall![1] as (module: Modules[number]) => void;
    expect(
      Array.from(container.querySelectorAll('[aria-label^="Модуль "]'), node =>
        node.getAttribute('aria-label'),
      ),
    ).toEqual([
      'Модуль 2, 1',
      'Модуль 2, 0',
      'Модуль 1, 1',
      'Модуль 1, 0',
      'Модуль 0, 1',
      'Модуль 0, 0',
    ]);
    const firstCell = cell(2, 0);
    expect(current()).toBe(firstCell);
    expect(status()).toContain('0 из 6');
    act(() => publish({ x: 2, y: 0, info: { t: 36.5 } }));
    expect(cell(2, 0)).toBe(firstCell);
    expect(firstCell.textContent).toContain('36.5');
    expect(current()).toBe(cell(2, 1));
    expect(status()).toContain('1 из 6');
    act(() => publish({ x: 2, y: 1, error: 'Не удалось выбрать модуль' }));
    expect(cell(2, 1).querySelector('title')?.textContent).toBe('Не удалось выбрать модуль');
    expect(current()).toBe(cell(1, 0));
    expect(status()).toContain('2 из 6');
    await act(async () => {
      toolbar().cancel();
      await first.promise;
    });
    expect(current()).toBeNull();
    expect(status()).toBe('Опрос прерван · 2 из 6');
    expect(firstCell.textContent).toContain('36.5');
    act(() => toolbar().start());
    act(() => publish({ x: 1, y: 0, info: { t: 82 } }));
    expect(status()).toContain('0 из 6');
    expect(container.querySelector('table')).toBeNull();
    expect(current()).toBe(cell(2, 0));
    const publishNext = mock.start.mock.lastCall![1] as (module: Modules[number]) => void;
    await act(async () => {
      for (let x = 2; x >= 0; x -= 1) {
        publishNext({ x, y: 0, info: { t: 0 } });
        publishNext({ x, y: 1, info: { t: 21 } });
      }
      second.resolve([]);
      await second.promise;
    });
    expect(current()).toBeNull();
    expect(status()).toBe('Опрос завершён · 6 из 6');
    expect(container.querySelectorAll('table')).toHaveLength(6);
  } finally {
    act(() => root.unmount());
  }
});
