import { configureStore } from '@reduxjs/toolkit';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import charonApi from '../api/charon';
import Devices from './Devices';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
afterAll(() => vi.unstubAllGlobals());

const state = vi.hoisted(() => ({
  devices: vi.fn<() => unknown[]>(() => []),
  novastars: vi.fn<() => unknown[]>(() => []),
  discover: vi.fn(),
  refetch: vi.fn(),
  reloadNibus: vi.fn(),
  enqueueSnackbar: vi.fn(),
  query: vi.fn(),
  dispatch: vi.fn(),
  version: '5.8.1',
}));

vi.mock('../../common/authBaseQuery', () => ({ default: state.query }));
vi.mock('/@common/remote', () => ({ isRemoteSession: true, version: '5.8.1' }));
vi.mock('../api/novastar', () => ({
  useNovastars: () => ({
    novastars: state.novastars(),
    isUninitialized: false,
    refetch: state.refetch,
  }),
  useDiscoverMutation: () => [state.discover],
}));
vi.mock('../api/screens', () => ({ useGetAddressesQuery: () => ({ data: [] }) }));
vi.mock('../store', () => ({
  useDispatch: () => state.dispatch,
  useSelector: (selector: () => unknown) => selector(),
}));
vi.mock('../store/selectors', () => ({
  filterDevicesByAddress: () => [],
  selectAllDevicesWithParent: state.devices,
  selectCurrentDeviceId: () => undefined,
  selectCurrentTab: () => 'devices',
  selectSessionVersion: () => state.version,
}));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: state.enqueueSnackbar }) }));

describe('Devices refresh', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'nibus', {
      configurable: true,
      value: { reloadDevices: state.reloadNibus },
    });
    state.discover.mockReturnValue({ unwrap: () => Promise.resolve() });
    state.refetch.mockReturnValue({ unwrap: () => Promise.resolve() });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() => root.render(<Devices />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    state.devices.mockReset();
    state.novastars.mockReset();
  });

  it('distinguishes network devices, serial ports and downstream NiBUS devices', () => {
    const charon = {
      id: 'gateway',
      mib: 'charon',
      path: 'Charon 192.168.23.14:9761',
      address: '::F3:06',
    };
    state.devices.mockReturnValue([
      charon,
      { ...charon, id: 'relay', path: charon.path + ' [GMIB]' },
      { ...charon, id: 'child', mib: 'display', parent: charon },
      { id: 'usb', mib: 'minihost', path: 'COM4', address: '::11:22' },
    ]);
    state.novastars.mockReturnValue([
      { path: 'taurus:123', taurus: { address: '192.168.0.10', port: 16606 } },
      { path: '192.168.0.11:5200' },
      { path: '192.168.0.12/COM3', isSerial: true },
      { path: '/dev/tty.usbserial-0001' },
    ]);
    act(() => root.render(<Devices />));
    const icon = (id: string) => container.querySelector(`[data-id="${id}"] svg:last-child`);
    for (const id of ['gateway', 'relay', 'taurus:123', '192.168.0.11:5200']) {
      expect(icon(id)?.getAttribute('data-testid')).toBe('LanOutlinedIcon');
    }
    expect(icon('taurus:123')?.getAttribute('aria-label')).toContain('192.168.0.10:16606');
    expect(icon('child')?.getAttribute('data-testid')).toBe('LinkIcon');
    for (const id of ['usb', '192.168.0.12/COM3', '/dev/tty.usbserial-0001']) {
      expect(icon(id)?.getAttribute('data-testid')).toBe('UsbIcon');
    }
  });

  const refresh = async (container: HTMLElement) => {
    await act(async () => {
      container
        .querySelector('[title="Повторить поиск"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });
  };

  it('rereads the existing NovaStar list even without a discovery event', async () => {
    await refresh(container);
    expect(state.reloadNibus).toHaveBeenCalledOnce();
    expect(state.discover).toHaveBeenCalledOnce();
    expect(state.refetch).toHaveBeenCalledOnce();
    expect(state.enqueueSnackbar).not.toHaveBeenCalled();
  });

  it('still rereads the list when discovery fails and reports the failure', async () => {
    state.discover.mockReturnValue({ unwrap: () => Promise.reject(new Error('offline')) });
    await refresh(container);
    expect(state.refetch).toHaveBeenCalledOnce();
    expect(state.enqueueSnackbar).toHaveBeenCalledWith(
      'Не удалось повторить поиск NovaStar/Taurus',
      {
        variant: 'error',
      },
    );
  });

  it('ignores repeated clicks while discovery is in progress', async () => {
    let resolveDiscovery!: () => void;
    state.discover.mockReturnValue({
      unwrap: () =>
        new Promise<void>(resolve => {
          resolveDiscovery = resolve;
        }),
    });
    await refresh(container);
    await refresh(container);
    expect(state.discover).toHaveBeenCalledOnce();
    expect(state.refetch).not.toHaveBeenCalled();
    await act(async () => {
      resolveDiscovery();
      await Promise.resolve();
    });
    expect(state.refetch).toHaveBeenCalledOnce();
  });
});

describe('Devices manual Charon list', () => {
  const ip = '192.168.23.14';
  const found = { address: ip, remember: false, status: 'relay', owner: '192.168.23.11' };
  const entries = { discovered: [found], manual: [] };
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const button = (text: string) =>
    [...document.querySelectorAll('button')].find(button => button.textContent === text)!;
  const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  const trigger = () => byLabel('Добавить Charon по IP');

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    state.version = '5.8.1';
    state.query.mockResolvedValue({ data: entries });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });
  function render() {
    const store = configureStore({
      reducer: {
        [charonApi.reducerPath]: charonApi.reducer,
        config: () => ({ version: state.version }),
      },
      middleware: getDefault => getDefault().concat(charonApi.middleware),
    });
    act(() =>
      root.render(
        <Provider store={store}>
          <Devices />
        </Provider>,
      ),
    );
  }
  async function click(target: HTMLElement) {
    await act(async () => {
      target.click();
      await Promise.resolve();
    });
    await act(() => vi.advanceTimersByTimeAsync(50));
  }
  const enterAddress = (address: string) => {
    const input = byLabel('IPv4-адрес')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        address,
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  it('hides the action on older hosts and sends no requests', () => {
    state.version = '5.8.0';
    render();
    expect(trigger()).toBeNull();
    expect(state.query).not.toHaveBeenCalled();
  });

  it('shows connection help on demand and dismisses it without submitting or losing edits', async () => {
    render();
    await click(trigger()!);
    await click(button('Добавить'));
    enterAddress(ip);
    const help = byLabel('Как подключить Charon по IP')!;
    const text = 'Нажмите «Сохранить», чтобы подключиться';
    expect(document.body.textContent).not.toContain(text);
    await click(help);
    expect(help.getAttribute('aria-expanded')).toBe('true');
    const popup = document.getElementById('charon-help')!;
    expect(popup.textContent).toContain(text);
    act(() => {
      popup.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(document.body.textContent).not.toContain(text);
    expect(help.getAttribute('aria-expanded')).toBe('false');
    expect((byLabel('IPv4-адрес') as HTMLInputElement).value).toBe(ip);
    expect(button('Сохранить').disabled).toBe(false);
    expect(state.query).toHaveBeenCalledOnce();
  });

  it('opens by keyboard without toggling the accordion and cancels unsaved edits', async () => {
    render();
    expect(state.query).not.toHaveBeenCalled();
    await act(async () => {
      trigger()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await Promise.resolve();
    });
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(state.dispatch).not.toHaveBeenCalled();
    expect(state.query).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain('Через GMIB 192.168.23.11');
    await click(button('Добавить'));
    enterAddress('192.168.23.999');
    expect(button('Сохранить').disabled).toBe(true);
    enterAddress(ip);
    expect(button('Сохранить').disabled).toBe(false);
    expect(byLabel('Добавить ' + ip)).toBeNull();
    expect((document.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(
      false,
    );
    await click(button('Отмена'));
    expect(state.query).toHaveBeenCalledOnce();
  });

  it('moves a discovered gateway to the editable list, persists it once and restores discovery on removal', async () => {
    render();
    await click(trigger()!);
    await click(byLabel('Добавить ' + ip)!);
    expect(byLabel('Добавить ' + ip)).toBeNull();
    await click(byLabel('Запомнить адрес ' + ip)!);
    await click(button('Сохранить'));
    expect(state.query.mock.calls.at(-1)?.[0]).toMatchObject({
      url: 'charon',
      method: 'PUT',
      body: { upsert: [{ address: ip, remember: true }], remove: [] },
    });
    state.query.mockResolvedValueOnce({
      data: { manual: [{ ...found, remember: true }], discovered: [] },
    });
    await click(trigger()!);
    await click(byLabel('Удалить ' + ip)!);
    await click(button('Сохранить'));
    expect(state.query.mock.calls.at(-1)?.[0]).toMatchObject({
      method: 'PUT',
      body: { upsert: [], remove: [ip] },
    });
    await click(trigger()!);
    expect(byLabel('Добавить ' + ip)).toBeTruthy();
    expect(byLabel('Удалить ' + ip)).toBeNull();
    expect(state.dispatch).not.toHaveBeenCalled();
  });

  it('handles a missing endpoint without polling it again', async () => {
    state.query.mockResolvedValue({ error: { status: 404 } });
    render();
    await click(trigger()!);
    expect(document.body.textContent).toContain('не поддерживает добавление Charon');
    expect(button('Сохранить')).toBeUndefined();
    await act(() => vi.advanceTimersByTimeAsync(9000));
    expect(state.query).toHaveBeenCalledOnce();
  });

  it('updates live status without losing edits, rejects duplicate IPs and stops polling on close', async () => {
    state.query.mockResolvedValue({ data: { manual: [found], discovered: [] } });
    render();
    await click(trigger()!);
    await click(byLabel('Запомнить адрес ' + ip)!);
    state.query.mockResolvedValue({
      data: { manual: [{ ...found, status: 'direct' }], discovered: [] },
    });
    await act(() => vi.advanceTimersByTimeAsync(3100));
    expect(document.body.textContent).toContain('Подключён напрямую');
    expect((byLabel('Запомнить адрес ' + ip) as HTMLInputElement).checked).toBe(true);
    await click(button('Добавить'));
    const [first, second] = document.querySelectorAll<HTMLInputElement>(
      '[aria-label="IPv4-адрес"]',
    );
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        second,
        first.value,
      );
      second.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.body.textContent).toContain('Адрес уже в списке');
    expect(button('Сохранить').disabled).toBe(true);
    await click(button('Отмена'));
    await act(() => vi.advanceTimersByTimeAsync(9000));
    expect(state.query).toHaveBeenCalledTimes(2);
  });
});
