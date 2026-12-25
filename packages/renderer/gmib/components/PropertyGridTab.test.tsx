import type { DeviceId } from '@nibus/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import type { DeviceState } from '../store/devicesSlice';
import PropertyGridTab from './PropertyGridTab';

const mock = vi.hoisted(() => {
  const device: Pick<DeviceState, 'mib' | 'isBusy' | 'error' | 'props'> = {
    mib: 'minihost3',
    isBusy: 0,
    error: 'Не удалось обновить свойства',
    props: { hres: { status: 'succeeded', value: 64, raw: 64 } },
  };
  return { dispatch: vi.fn(), device };
});
vi.mock('../store', () => ({
  useDevice: () => mock.device,
  useDispatch: () => mock.dispatch,
  useSelector: (selector: () => unknown) => selector(),
}));
vi.mock('../store/selectors', () => ({
  selectCurrentTab: () => 'devices',
  selectMibByKey: () => ({
    properties: { hres: { displayName: 'Ширина', isReadable: true } },
  }),
}));
vi.mock('../store/deviceThunks', () => ({
  reloadDevice: (id: DeviceId) => ({ type: 'reload', id }),
}));
vi.mock('./PropertyGridToolbar', () => ({ default: () => null }));

it('offers a retry only on the active, idle properties tab and restores the grid on recovery', () => {
  vi.stubGlobal('nibus', { setDeviceValue: () => vi.fn() });
  const id = '1.2.3' as DeviceId;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (selected: boolean) => {
    act(() => root.render(<PropertyGridTab id={id} selected={selected} />));
  };
  try {
    render(false);
    expect(container.textContent).toBe('');
    mock.device.isBusy = 1;
    render(true);
    expect(container.textContent).toContain(mock.device.error);
    expect(container.querySelector('button')).toBeNull();

    render(false);
    mock.device.isBusy = 0;
    render(true);
    const retry = container.querySelector('button')!;
    expect(retry.textContent).toBe('Обновить');
    act(() => retry.click());
    expect(mock.dispatch).toHaveBeenCalledExactlyOnceWith({ type: 'reload', id });

    render(false);
    mock.device.error = undefined;
    render(true);
    expect(container.textContent).not.toContain('Не удалось обновить свойства');
    expect(container.textContent).toContain('Ширина');
    expect(container.textContent).toContain('64');
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
