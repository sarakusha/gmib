import type { DeviceId } from '@nibus/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import DeviceTabs from './DeviceTabs';

const mock = vi.hoisted(() => ({
  device: {
    address: '::1:01',
    id: 'gateway' as DeviceId,
    path: 'Charon 192.0.2.1:9761',
    mib: 'charon',
    connected: true,
    isEmptyAddress: false,
    isBusy: 0,
  },
  flashing: false,
  progress: 0,
  remote: false,
  version: undefined as string | undefined,
  sessionVersion: undefined as string | undefined,
  open: vi.fn(),
  inspect: vi.fn(),
  flash: vi.fn(),
  confirm: vi.fn(),
  enqueueSnackbar: vi.fn(),
  closeSnackbar: vi.fn(),
}));

vi.mock('../store', () => ({ useSelector: (selector: () => unknown) => selector() }));
vi.mock('../store/selectors', () => ({
  selectCurrentTab: () => 'devices',
  selectCurrentDeviceId: () => mock.device.id,
  selectDeviceById: () => mock.device,
  selectFlashing: () => mock.flashing,
  selectProgress: () => mock.progress,
  selectSessionVersion: () => mock.sessionVersion,
}));
vi.mock('/@common/remote', () => ({
  get isRemoteSession() {
    return mock.remote;
  },
  get version() {
    return mock.version;
  },
}));
vi.mock('notistack', () => ({ useSnackbar: () => mock }));
vi.mock('./FirmwareTab', () => ({ default: () => <span>Minihost</span> }));
vi.mock('./TelemetryTab', () => ({ default: () => null }));
vi.mock('./PropertyGridTab', () => ({ default: () => null }));

describe('Charon firmware', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  const render = () => act(() => root.render(<DeviceTabs id={mock.device.id} />));
  const button = (text: string) => {
    const match = Array.from(container.querySelectorAll('button')).find(
      item => item.textContent === text || item.getAttribute('aria-label') === text,
    );
    if (!match) throw new Error(`Missing button: ${text}`);
    return match;
  };
  const click = (text: string) =>
    act(async () => {
      button(text).click();
      await Promise.resolve();
    });
  const choose = () => click('Выбрать прошивку Charon');

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('dialogs', { showOpenDialogSync: mock.open });
    vi.stubGlobal('nibus', { inspectCharonFirmware: mock.inspect, flashCharon: mock.flash });
    vi.stubGlobal('confirm', mock.confirm);
    mock.remote = false;
    mock.version = undefined;
    mock.sessionVersion = undefined;
    mock.device.isEmptyAddress = false;
    mock.flashing = false;
    mock.progress = 0;
    mock.open.mockReturnValue(['/test.chr']);
    mock.inspect.mockResolvedValue({ version: '2.2', build: 12, sha256: 'digest' });
    mock.enqueueSnackbar.mockReturnValue('progress');
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it.each([
    { empty: true, remote: false, version: '1.0.0', visible: false },
    { empty: false, remote: false, version: '1.0.0', visible: true },
    { empty: false, remote: true, version: '5.7.8', visible: false },
    { empty: false, remote: true, version: '5.8.0', visible: true },
    { empty: false, remote: true, version: '5.8.1', visible: true },
  ])('gates Charon for %o', ({ empty, remote, version, visible }) => {
    mock.device.isEmptyAddress = empty;
    mock.remote = remote;
    mock.sessionVersion = version;
    render();
    expect(container.textContent?.includes('Прошивка')).toBe(visible);
    expect(container.textContent).not.toContain('Minihost');
    expect(mock.inspect).not.toHaveBeenCalled();
  });

  it.each([
    { session: undefined, visible: false },
    { session: '5.8.0', visible: true },
  ])('prefers the session version over the URL for %o', ({ session, visible }) => {
    mock.remote = true;
    mock.version = '5.7.8';
    mock.sessionVersion = session;
    render();
    expect(container.textContent?.includes('Прошивка')).toBe(visible);
  });

  it('prevents overlapping inspections and discards a previous file on failure', async () => {
    render();
    await click('Прошивка');
    await choose();
    expect(button('Прошить').disabled).toBe(false);
    const inspection = Promise.withResolvers<void>();
    mock.inspect.mockReturnValueOnce(inspection.promise);
    await choose();
    await choose();
    expect(mock.inspect).toHaveBeenCalledTimes(2);
    expect(button('Прошить').disabled).toBe(true);
    await act(async () => {
      inspection.reject(new Error('Ошибка CRC'));
      await Promise.resolve();
    });
    expect(mock.enqueueSnackbar).toHaveBeenCalledWith('Ошибка CRC', { variant: 'error' });
    expect(button('Прошить').disabled).toBe(true);
    expect(container.textContent).not.toContain('digest');
  });

  it('confirms the target and reports success only after reboot, even when the device disappears', async () => {
    render();
    const update = Promise.withResolvers<void>();
    mock.flash.mockReturnValue(update.promise);
    await click('Прошивка');
    await choose();
    expect(mock.inspect).toHaveBeenCalledWith('/test.chr');
    expect(container.textContent).toContain('версия 2.2, сборка 12');
    await click('Прошить');
    expect(mock.confirm).toHaveBeenCalledWith(
      expect.stringMatching(/Charon ::1:01.*192\.0\.2\.1:9761.*2\.2/),
    );
    expect(mock.flash).not.toHaveBeenCalled();
    mock.confirm.mockReturnValue(true);
    await click('Прошить');
    await click('Прошить');
    expect(mock.flash).toHaveBeenCalledOnce();
    expect(mock.flash).toHaveBeenCalledWith(
      { id: 'gateway', address: '::1:01', path: mock.device.path },
      '/test.chr',
      'digest',
    );
    expect(mock.enqueueSnackbar).toHaveBeenCalledWith(expect.anything(), { persist: true });
    mock.progress = 100;
    act(() => root.render(mock.enqueueSnackbar.mock.calls[0][0]));
    expect(container.textContent).toContain('Ожидание перезагрузки');
    expect(mock.enqueueSnackbar).toHaveBeenCalledOnce();
    await act(async () => {
      update.resolve();
      await update.promise;
    });
    expect(mock.closeSnackbar).toHaveBeenCalledWith('progress');
    expect(mock.enqueueSnackbar).toHaveBeenLastCalledWith(expect.stringContaining('::1:01'), {
      variant: 'success',
    });
  });

  it('blocks concurrent flashing', async () => {
    mock.flashing = true;
    render();
    await click('Прошивка');
    await choose();
    expect(mock.open).not.toHaveBeenCalled();
  });

  it('reports missing confirmation as an error', async () => {
    render();
    await click('Прошивка');
    await choose();
    mock.confirm.mockReturnValue(true);
    mock.flash.mockRejectedValue(new Error('Нет подтверждения'));
    await click('Прошить');
    expect(mock.closeSnackbar).toHaveBeenCalledWith('progress');
    expect(mock.enqueueSnackbar).toHaveBeenLastCalledWith(
      'Charon ::1:01 · Charon 192.0.2.1:9761. Нет подтверждения',
      {
        variant: 'error',
      },
    );
    expect(button('Прошить').disabled).toBe(false);
  });
});
