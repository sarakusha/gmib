import type { DeviceId } from '@nibus/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import TelemetryTab from './TelemetryTab';

const mock = vi.hoisted(() => ({
  id: '1.2.3' as DeviceId,
  setToolbar: vi.fn<(toolbar: React.ReactElement<{ start: () => void }> | null) => void>(),
  start: vi.fn(),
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
vi.mock('../providers/ToolbarProvider', () => ({ useToolbar: () => [null, mock.setToolbar] }));
vi.mock('../store/selectors', () => ({
  selectCurrentTab: () => 'devices',
  selectCurrentDeviceId: () => mock.id,
}));
vi.mock('../store', () => ({
  useSelector: (selector: () => unknown) => selector(),
  useDevice: () => ({ mib: 'minihost3', props: mock.props }),
}));

afterEach(() => vi.unstubAllGlobals());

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
      setValue.call(inputs[1], '4');
      inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
      setValue.call(inputs[3], '39');
      inputs[3].dispatchEvent(new Event('input', { bubbles: true }));
    });
    render(false);
    mock.props.hres = { value: 65 };
    mock.props.maxModulesV = { value: 40 };
    render(true);
    await act(async () => {
      mock.setToolbar.mock.lastCall![0]!.props.start();
      await Promise.resolve();
    });
    expect(mock.start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ xMin: 0, xMax: 4, yMin: 0, yMax: 39 }),
      expect.any(Function),
    );
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
