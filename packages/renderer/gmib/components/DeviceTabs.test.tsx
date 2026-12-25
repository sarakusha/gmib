import type { DeviceId } from '@nibus/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import DeviceTabs from './DeviceTabs';

const mock = vi.hoisted(() => ({
  remote: false,
  id: '' as DeviceId,
  telemetry: vi.fn(() => null),
}));
vi.mock('/@common/remote', () => ({
  get isRemoteSession() {
    return mock.remote;
  },
  version: '5.7.8',
}));
vi.mock('../store', () => ({ useSelector: (selector: () => unknown) => selector() }));
vi.mock('../store/selectors', () => ({
  selectCurrentTab: () => 'devices',
  selectCurrentDeviceId: () => mock.id,
  selectSessionVersion: () => undefined,
  selectDeviceById: () => ({ id: mock.id, mib: mock.id, isEmptyAddress: false }),
}));
vi.mock('./TelemetryTab', () => ({ default: mock.telemetry }));
vi.mock('./PropertyGridTab', () => ({
  default: ({ selected }: { selected: boolean }) => selected && <span>Параметры устройства</span>,
}));
vi.mock('./FirmwareTab', () => ({ default: () => null }));
vi.mock('./CharonFirmwareTab', () => ({ default: () => null }));

it.each([false, true])(
  'keeps Minihost 2.06 properties without mounting diagnostics (remote %s)',
  remote => {
    mock.remote = remote;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const render = (mib: string) => {
      mock.id = mib as DeviceId;
      act(() => root.render(<DeviceTabs id={mock.id} />));
    };
    const diagnostics = () =>
      Array.from(container.querySelectorAll('button')).find(
        button => button.textContent === 'Диагностика',
      );
    try {
      render('minihost_v2.06b');
      expect(diagnostics()).toBeDefined();
      act(() => diagnostics()!.click());
      expect(container.textContent).not.toContain('Параметры устройства');
      mock.telemetry.mockClear();
      render('minihost_v2.06');
      expect(diagnostics()).toBeUndefined();
      expect(mock.telemetry).not.toHaveBeenCalled();
      expect(container.textContent).toContain('Параметры устройства');
      render('minihost3');
      expect(diagnostics()).toBeDefined();
      expect(mock.telemetry).toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  },
);
