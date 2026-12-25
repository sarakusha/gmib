import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import ScreenUsbControllers from './ScreenUsbControllers';

const host = vi.hoisted(() => ({
  isRemoteSession: true,
  version: undefined as string | undefined,
}));
const ui = vi.hoisted(() => ({
  list: vi.fn(() => ({
    novastars: [
      { path: '/COM3', info: { name: 'MCTRL300' }, connected: true, isSerial: true },
      { path: '/USB@2-1', connected: true, isSerial: true },
      { path: 'host/COM8', isSerial: true, connected: true },
      { path: 'taurus:1234', connected: true },
    ],
  })),
  save: vi.fn(),
  notify: vi.fn(),
  version: undefined as string | undefined,
}));
vi.mock('/@common/remote', () => host);
vi.mock('../api/novastar', () => ({ useNovastars: ui.list }));
vi.mock('../api/screens', () => ({
  useScreens: () => ({ screens: [] }),
  useSetScreenUsbMutation: () => [ui.save, { isLoading: false }],
}));
vi.mock('../store', () => ({ useSelector: (selector: () => unknown) => selector() }));
vi.mock('../store/selectors', () => ({
  selectDisableNet: () => true,
  selectSessionVersion: () => ui.version,
}));
vi.mock('notistack', () => ({ enqueueSnackbar: ui.notify }));

const screen = { id: 3, name: 'B', left: 0, top: 0 };
const click = (element: HTMLElement) =>
  act(async () => {
    element.click();
    await Promise.resolve();
  });
function render(usbControllers?: string[]) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(<ScreenUsbControllers screen={{ ...screen, usbControllers }} readonly={false} />),
  );
  return {
    container,
    close: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  host.isRemoteSession = true;
  host.version = undefined;
  ui.version = undefined;
});

it.each([
  [true, undefined, false],
  [true, '5.8.5', false],
  [true, '5.9.0', true],
  [true, '5.10.0', true],
  [false, undefined, true],
] as const)(
  'gates the editor and its subscription for remote=%s version=%s',
  (remote, version, visible) => {
    host.isRemoteSession = remote;
    host.version = version;
    const { container, close } = render();
    try {
      expect(ui.list.mock.calls.length > 0).toBe(visible);
      expect(container.querySelectorAll('input').length).toBe(visible ? 2 : 0);
      if (visible) {
        expect(container.textContent).toContain('MCTRL300');
        expect(container.textContent).not.toContain('host/COM8');
        expect(container.textContent).not.toContain('taurus:');
      }
    } finally {
      close();
    }
  },
);

it('uses the connected host version, keeps offline ports visible and distinguishes clearing from resetting', async () => {
  host.version = '5.8.5';
  ui.version = '5.9.0';
  ui.save.mockReturnValue({ unwrap: vi.fn().mockResolvedValue({}) });
  const { container, close } = render(['/COM8']);
  try {
    expect(container.textContent).toContain('/COM8 · Нет связи');
    const inputs = container.querySelectorAll<HTMLInputElement>('input');
    expect(inputs[2].checked).toBe(true);
    await click(inputs[0]);
    expect(ui.save).toHaveBeenLastCalledWith({ id: 3, paths: ['/COM8', '/COM3'] });
    await click(inputs[2]);
    expect(ui.save).toHaveBeenLastCalledWith({ id: 3, paths: [] });
    await click(container.querySelector('button')!);
    expect(ui.save).toHaveBeenLastCalledWith({ id: 3, paths: null });
  } finally {
    close();
  }
});

it('reports a rejected assignment without showing it as saved', async () => {
  host.isRemoteSession = false;
  vi.stubGlobal('log', vi.fn());
  ui.save.mockReturnValue({
    unwrap: vi.fn().mockRejectedValue(new Error('offline')),
  });
  const { container, close } = render();
  try {
    const input = container.querySelector('input')!;
    await click(input);
    expect(input.checked).toBe(false);
    expect(ui.notify).toHaveBeenCalledExactlyOnceWith('Не удалось сохранить привязку USB', {
      variant: 'error',
    });
  } finally {
    close();
  }
});
