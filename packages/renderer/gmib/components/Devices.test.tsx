import { configureStore } from '@reduxjs/toolkit';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import charonApi from '../api/charon';
import Devices from './Devices';

afterAll(() => vi.unstubAllGlobals());

const state = vi.hoisted(() => ({
  devices: vi.fn<() => unknown[]>(() => []),
  novastars: vi.fn<() => unknown[]>(() => []),
  usbConnections: vi.fn(),
  masterAddress: vi.fn(),
  masterIssue: vi.fn(),
  openMaster: vi.fn(),
  tab: 'devices',
  remote: true,
  discover: vi.fn(),
  refetch: vi.fn(),
  reloadNibus: vi.fn(),
  enqueueSnackbar: vi.fn(),
  query: vi.fn(),
  dispatch: vi.fn(),
  version: '5.8.1',
}));

vi.mock('../../common/authBaseQuery', () => ({ default: state.query }));
vi.mock('../providers/TaurusRoutesProvider', () => ({
  useTaurusRoutes: () => ({ status: { usbConnections: state.usbConnections() } }),
}));
vi.mock('/@common/remote', () => ({
  host: '192.168.23.72',
  get isRemoteSession() {
    return state.remote;
  },
  version: '5.8.1',
}));
vi.mock('../api/novastar', () => ({
  useNovastars: () => ({
    novastars: state.novastars(),
    masterAddress: state.masterAddress(),
    masterIssue: state.masterIssue(),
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
  selectCurrentTab: () => state.tab,
  selectSessionVersion: () => state.version,
}));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: state.enqueueSnackbar }) }));

function TestDevices() {
  const [store] = React.useState(() =>
    configureStore({
      reducer: {
        [charonApi.reducerPath]: charonApi.reducer,
        config: () => ({ version: state.version }),
      },
      middleware: getDefault => getDefault().concat(charonApi.middleware),
    }),
  );
  return (
    <Provider store={store}>
      <Devices />
    </Provider>
  );
}

describe('Devices refresh', () => {
  const address = '192.168.23.24:9002';
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const login = () =>
    [...container.querySelectorAll('button')].find(b => b.textContent === 'Войти');
  const retry = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Повторить запрос к GMIB"]') ??
    undefined;
  const signIn = () =>
    act(async () => {
      login()!.click();
      await Promise.resolve();
    });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('openNovastarMaster', state.openMaster.mockResolvedValue(true));
    Object.defineProperty(window, 'nibus', {
      configurable: true,
      value: { reloadDevices: state.reloadNibus },
    });
    state.query.mockResolvedValue({ data: { manual: [], discovered: [] } });
    state.discover.mockReturnValue({ unwrap: () => Promise.resolve() });
    state.refetch.mockReturnValue({ unwrap: () => Promise.resolve() });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() => root.render(<TestDevices />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    state.devices.mockReset();
    state.novastars.mockReset();
    state.usbConnections.mockReset();
    state.masterAddress.mockReset();
    state.masterIssue.mockReset();
    state.remote = true;
  });

  it.each([
    [false, 'Этот компьютер'],
    [true, '192.168.23.72'],
  ])('identifies the current host as master even without devices (remote %s)', (remote, label) => {
    state.remote = remote;
    state.masterAddress.mockReturnValue('local');
    act(() => root.render(<TestDevices />));
    const heading = container.querySelector('#novastar-master')!;
    expect(heading.textContent).toBe(`Управление через ${label}`);
    const hostLine = heading.querySelector('span')!;
    expect(hostLine.textContent).toBe(label);
    expect(getComputedStyle(hostLine).display).toBe('block');
    expect(getComputedStyle(heading.closest('li')!).borderTopWidth).toBe('0px');
    expect(
      container.querySelector('[aria-controls="devices"]')?.getAttribute('aria-expanded'),
    ).toBe('true');
    expect(login()).toBeUndefined();
  });

  it('lists NiBUS and USB before the master, then only network controllers and Taurus', () => {
    state.remote = false;
    state.devices.mockReturnValue([
      { id: 'relay', mib: 'charon', path: '192.168.1.3:9761', address: '::22' },
    ]);
    state.novastars.mockReturnValue([
      { path: 'taurus:123', taurus: { address: '192.168.0.10', port: 16606 } },
      { path: '192.168.0.12/COM3', isSerial: true },
      { path: '192.168.0.11:5200' },
      { path: '/dev/tty.usbserial-0001' },
    ]);
    state.masterAddress.mockReturnValue(address);
    act(() => root.render(<TestDevices />));
    const rows = [...container.querySelectorAll<HTMLElement>('[data-id], #novastar-master')];
    expect(rows.map(row => row.dataset.id ?? row.textContent)).toEqual([
      'relay',
      '192.168.0.12/COM3',
      '/dev/tty.usbserial-0001',
      'Управление через 192.168.23.24',
      'taurus:123',
      '192.168.0.11:5200',
    ]);
    expect(login()).toBeUndefined();
    expect(getComputedStyle(rows[3].closest('li')!).borderTopWidth).toBe('1px');
    const tooltip = (row: HTMLElement) =>
      row.querySelector('svg:last-child')?.getAttribute('aria-label');
    for (const row of rows.slice(0, 3)) {
      expect(tooltip(row)).not.toContain('Управление через');
    }
    for (const row of rows.slice(4)) {
      expect(tooltip(row)).toContain('Управление через 192.168.23.24');
      expect(row.closest('[role="group"]')?.getAttribute('aria-labelledby')).toBe(rows[3].id);
    }
    state.masterAddress.mockReturnValue(undefined);
    act(() => root.render(<TestDevices />));
    expect(container.querySelector('#novastar-master')).toBeNull();
    expect(container.querySelectorAll('[data-id]')).toHaveLength(5);
    expect(container.querySelector('[role="group"]')).toBeNull();
  });

  it('offers sign-in even without devices and opens only the selected master on click', async () => {
    state.remote = false;
    state.masterIssue.mockReturnValue({ kind: 'auth', address });
    act(() => root.render(<TestDevices />));
    expect(
      container.querySelector('[aria-controls="devices"]')?.getAttribute('aria-expanded'),
    ).toBe('true');
    expect(container.textContent).toContain('Управление через 192.168.23.24');
    expect(container.textContent).not.toContain(':9002');
    expect(state.openMaster).not.toHaveBeenCalled();
    await signIn();
    expect(state.openMaster).toHaveBeenCalledExactlyOnceWith(address);
    expect(state.enqueueSnackbar).not.toHaveBeenCalled();

    state.masterAddress.mockReturnValue(address);
    state.masterIssue.mockReturnValue(undefined);
    act(() => root.render(<TestDevices />));
    expect(login()).toBeUndefined();
    expect(container.textContent).toContain('Управление через 192.168.23.24');
  });

  it('keeps a custom port visible and handles a change of master before sign-in', async () => {
    state.remote = false;
    state.masterIssue.mockReturnValue({ kind: 'auth', address: '192.168.23.24:9102' });
    state.openMaster.mockResolvedValueOnce(false);
    act(() => root.render(<TestDevices />));
    expect(container.textContent).toContain('192.168.23.24:9102');
    await signIn();
    expect(state.openMaster).toHaveBeenCalledExactlyOnceWith('192.168.23.24:9102');
    expect(state.enqueueSnackbar).toHaveBeenCalledWith(expect.stringContaining('Повторите поиск'), {
      variant: 'info',
    });
  });

  it('directs a remote user to sign in on the remote computer without a local action', () => {
    state.masterIssue.mockReturnValue({ kind: 'auth', address });
    act(() => root.render(<TestDevices />));
    expect(container.textContent).toContain('На удалённом компьютере');
    expect(container.textContent).toContain('192.168.23.24');
    expect(login()).toBeUndefined();
    expect(state.openMaster).not.toHaveBeenCalled();
  });

  it('distinguishes network devices, serial ports and downstream NiBUS devices', async () => {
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
    await act(async () => {
      root.render(<TestDevices />);
      await Promise.resolve();
    });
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

  it('shows USB only for the matching local Taurus and preserves the master group', () => {
    const player = { serialNumber: 'T1', address: '192.0.2.1', port: 16606 };
    state.remote = false;
    state.masterAddress.mockReturnValue('local');
    state.novastars.mockReturnValue([{ path: 'taurus:T1', taurus: player }]);
    state.usbConnections.mockReturnValue([player]);
    const icon = () => {
      act(() => root.render(<TestDevices />));
      return container.querySelector('[data-id="taurus:T1"] svg:last-child');
    };
    const usb = icon();
    expect(usb?.getAttribute('data-testid')).toBe('UsbIcon');
    expect(usb?.getAttribute('aria-label')).toBe(
      'USB · 192.0.2.1:16606 · Управление через этот компьютер',
    );
    expect(usb?.closest('[aria-labelledby="novastar-master"]')).toBeTruthy();
    state.usbConnections.mockReturnValue([{ ...player, address: '192.0.2.2' }]);
    expect(icon()?.getAttribute('data-testid')).toBe('LanOutlinedIcon');
    state.usbConnections.mockReturnValue([{ ...player, serialNumber: 'T2' }]);
    expect(icon()?.getAttribute('data-testid')).toBe('LanOutlinedIcon');
    state.usbConnections.mockReturnValue([player]);
    state.remote = true;
    expect(icon()?.getAttribute('data-testid')).toBe('LanOutlinedIcon');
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
    expect(state.enqueueSnackbar).toHaveBeenCalledWith('Не удалось повторить поиск контроллеров', {
      variant: 'error',
    });
  });

  it('leaves auth feedback to the refreshed list and allows the next retry', async () => {
    state.discover.mockReturnValue({ unwrap: vi.fn().mockRejectedValue({ status: 401 }) });
    state.refetch.mockReturnValue({
      unwrap: () => Promise.resolve({ masterIssue: { kind: 'auth', address } }),
    });
    await refresh(container);
    await refresh(container);
    expect(state.reloadNibus).toHaveBeenCalledTimes(2);
    expect(state.refetch).toHaveBeenCalledTimes(2);
    expect(state.enqueueSnackbar).not.toHaveBeenCalled();
  });

  it('reports an unavailable master once after a failed search without offering login', async () => {
    const masterIssue = { kind: 'unavailable', address };
    state.remote = false;
    state.masterIssue.mockReturnValue(masterIssue);
    act(() => root.render(<TestDevices />));
    expect(container.textContent).toContain('Управление через 192.168.23.24');
    expect(container.textContent).not.toMatch(/недоступен/i);
    expect(retry()?.closest('[title]')?.getAttribute('title')).toBe('Повторить запрос к GMIB');
    expect(
      container.querySelector('[data-testid="WarningAmberIcon"]')?.getAttribute('aria-label'),
    ).toBe('Не удалось обновить список устройств через GMIB');
    expect(retry()?.querySelector('[data-testid="ReplayIcon"]')).toBeTruthy();
    expect(retry()?.textContent).toBe('');
    expect(login()).toBeUndefined();
    expect(state.enqueueSnackbar).not.toHaveBeenCalled();
    state.discover.mockReturnValue({ unwrap: vi.fn().mockRejectedValue({ status: 503 }) });
    state.refetch.mockReturnValue({ unwrap: () => Promise.resolve({ masterIssue }) });
    await refresh(container);
    expect(state.enqueueSnackbar).toHaveBeenCalledExactlyOnceWith(
      'Не удалось обновить список устройств через GMIB 192.168.23.24',
      { variant: 'error' },
    );
  });

  it('retries only the master list once and switches to sign-in when required', async () => {
    state.remote = false;
    state.masterIssue.mockReturnValue({ kind: 'unavailable', address });
    const pending = Promise.withResolvers<{ masterIssue: { kind: string; address: string } }>();
    state.refetch.mockReturnValue({ unwrap: () => pending.promise });
    act(() => root.render(<TestDevices />));
    act(() => {
      retry()!.click();
      retry()!.click();
    });
    expect(retry()?.disabled).toBe(true);
    expect(retry()?.querySelector('[role="progressbar"]')).toBeTruthy();
    await refresh(container);
    expect(state.refetch).toHaveBeenCalledOnce();
    expect(state.reloadNibus).not.toHaveBeenCalled();
    expect(state.discover).not.toHaveBeenCalled();
    const masterIssue = { kind: 'auth', address };
    await act(async () => {
      pending.resolve({ masterIssue });
      await pending.promise;
      state.masterIssue.mockReturnValue(masterIssue);
      root.render(<TestDevices />);
    });
    expect(retry()).toBeUndefined();
    expect(container.querySelector('[data-testid="WarningAmberIcon"]')).toBeNull();
    expect(login()?.disabled).toBe(false);
    expect(state.enqueueSnackbar).not.toHaveBeenCalled();
  });

  it('allows another retry in a remote session and clears the warning on recovery', async () => {
    const masterIssue = { kind: 'unavailable', address };
    state.masterIssue.mockReturnValue(masterIssue);
    state.refetch.mockReturnValueOnce({ unwrap: () => Promise.resolve({ masterIssue }) });
    act(() => root.render(<TestDevices />));
    await act(async () => {
      retry()!.click();
      await Promise.resolve();
    });
    expect(retry()?.disabled).toBe(false);
    expect(state.enqueueSnackbar).toHaveBeenCalledOnce();
    await act(async () => {
      retry()!.click();
      await Promise.resolve();
      state.masterIssue.mockReturnValue(undefined);
      state.masterAddress.mockReturnValue(address);
      state.novastars.mockReturnValue([
        { path: 'taurus:123', taurus: { address: '192.168.0.10', port: 16606 } },
      ]);
      root.render(<TestDevices />);
    });
    expect(state.refetch).toHaveBeenCalledTimes(2);
    expect(state.reloadNibus).not.toHaveBeenCalled();
    expect(state.discover).not.toHaveBeenCalled();
    expect(state.enqueueSnackbar).toHaveBeenCalledOnce();
    expect(retry()).toBeUndefined();
    expect(container.textContent).toContain('192.168.0.10');
  });

  it.each([
    [{ status: 401 }, { status: 503 }, 'Нет доступа к контроллерам'],
    [
      { status: 'PARSING_ERROR', originalStatus: 401 },
      { status: 503 },
      'Нет доступа к контроллерам',
    ],
    [{ status: 503 }, { status: 401 }, 'Нет доступа к контроллерам'],
    [{ status: 503 }, { status: 503 }, 'Не удалось повторить поиск контроллеров'],
  ])(
    'reports one error when discovery (%j) and list (%j) both fail on an older host',
    async (discoverError, listError, message) => {
      state.discover.mockReturnValue({ unwrap: vi.fn().mockRejectedValue(discoverError) });
      state.refetch.mockReturnValue({ unwrap: vi.fn().mockRejectedValue(listError) });
      await refresh(container);
      expect(state.reloadNibus).toHaveBeenCalledOnce();
      expect(state.refetch).toHaveBeenCalledOnce();
      expect(state.enqueueSnackbar).toHaveBeenCalledExactlyOnceWith(message, { variant: 'error' });
      expect(login()).toBeUndefined();
      expect(state.openMaster).not.toHaveBeenCalled();
    },
  );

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
  const gateway = {
    id: 'relay',
    mib: 'charon',
    path: `Charon ${ip}:9761 [GMIB]`,
    connected: true,
    address: '::F3:06',
  };
  const taurus = { path: 'taurus:123', taurus: { address: '192.168.0.10', port: 16606 } };
  const rows = () =>
    [...container.querySelectorAll<HTMLElement>('[data-id], h4')].map(
      row => row.dataset.id ?? row.textContent,
    );
  const groupOf = (id: string) =>
    container.querySelector(`[data-id="${id}"]`)?.closest('[role="group"]');
  const settle = () => act(() => vi.advanceTimersByTimeAsync(100));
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
    state.tab = 'devices';
    state.devices.mockReset();
    state.novastars.mockReset();
    state.masterAddress.mockReset();
    state.masterIssue.mockReset();
    state.remote = true;
  });
  function render() {
    act(() => root.render(<TestDevices />));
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
    state.devices.mockReturnValue([gateway]);
    render();
    expect(trigger()).toBeNull();
    expect(state.query).not.toHaveBeenCalled();
    expect(rows()).toEqual(['relay']);
  });

  it('groups a relayed gateway and its children with Taurus, keeping direct devices above', async () => {
    state.remote = false;
    state.version = '5.8.2';
    state.masterAddress.mockReturnValue(found.owner + ':9002');
    state.novastars.mockReturnValue([taurus, { path: 'COM4', isSerial: true }]);
    state.devices.mockReturnValue([
      gateway,
      { ...gateway, id: 'child', mib: 'display', parent: gateway },
      { ...gateway, id: 'direct', path: 'Charon 192.168.23.15:9761' },
    ]);
    render();
    await settle();
    expect(rows()).toEqual([
      'direct',
      'COM4',
      'Управление через 192.168.23.11',
      'relay',
      'child',
      taurus.path,
    ]);
    expect(groupOf('relay')).toBe(groupOf(taurus.path));
    expect(groupOf('child')).toBe(groupOf('relay'));
    expect(groupOf('relay')?.textContent).toContain('Charon' + ip);
    expect(groupOf('direct')).toBeNull();
    expect(groupOf('COM4')).toBeNull();
    expect(
      container.querySelector('[data-id="relay"] svg:last-child')?.getAttribute('aria-label'),
    ).toContain('Управление через ' + found.owner);
    expect(state.query).toHaveBeenCalledOnce();
  });

  it('uses the owner of each gateway, follows a change and ignores unverified BUSY hints', async () => {
    state.masterAddress.mockReturnValue('192.168.23.24:9002');
    state.novastars.mockReturnValue([taurus]);
    const second = { ...found, address: '192.168.23.15', owner: '192.168.23.24' };
    state.query.mockResolvedValue({ data: { manual: [found], discovered: [second] } });
    state.devices.mockReturnValue([
      gateway,
      { ...gateway, id: 'second', path: `Charon ${second.address}:9761 [GMIB]` },
    ]);
    render();
    await settle();
    expect(rows()).toEqual([
      'Управление через 192.168.23.24',
      'second',
      taurus.path,
      'Управление через 192.168.23.11',
      'relay',
    ]);
    const headings = [...container.querySelectorAll('h4')];
    expect(headings.map(h => getComputedStyle(h.closest('li')!).borderTopWidth)).toEqual([
      '0px',
      '1px',
    ]);
    expect(groupOf('relay')?.getAttribute('aria-labelledby')).not.toBe(
      groupOf('second')?.getAttribute('aria-labelledby'),
    );
    state.query.mockResolvedValue({
      data: { manual: [{ ...found, owner: second.owner }], discovered: [second] },
    });
    await act(() => vi.advanceTimersByTimeAsync(3100));
    expect(rows()).toEqual(['Управление через 192.168.23.24', 'relay', 'second', taurus.path]);
    state.query.mockResolvedValue({
      data: { manual: [{ ...found, status: 'busy' }], discovered: [second] },
    });
    await act(() => vi.advanceTimersByTimeAsync(3100));
    expect(groupOf('relay')).toBeNull();
    expect(groupOf('second')).toBe(groupOf(taurus.path));
  });

  it('keeps Charon visible without NovaStar and scopes sign-in to the full NovaStar endpoint', async () => {
    state.remote = false;
    state.devices.mockReturnValue([gateway]);
    render();
    await settle();
    expect(rows()).toEqual(['Управление через 192.168.23.11', 'relay']);
    expect(button('Войти')).toBeUndefined();
    const address = found.owner + ':9102';
    state.masterIssue.mockReturnValue({ kind: 'auth', address });
    render();
    await settle();
    expect(rows()).toEqual(['Управление через ' + address, 'relay']);
    expect(container.textContent).not.toContain('NovaStar');
    expect(container.querySelector('[data-id="relay"]')?.getAttribute('aria-disabled')).not.toBe(
      'true',
    );
    await click(button('Войти'));
    expect(state.openMaster).toHaveBeenCalledExactlyOnceWith(address);
  });

  it('only looks up owners while the list is expanded and a relay is present', async () => {
    state.tab = 'screens';
    state.devices.mockReturnValue([gateway]);
    render();
    await settle();
    expect(state.query).not.toHaveBeenCalled();
    state.tab = 'devices';
    render();
    await settle();
    expect(rows()).toEqual(['Управление через 192.168.23.11', 'relay']);
    state.devices.mockReturnValue([{ ...gateway, path: `Charon ${ip}:9761` }]);
    render();
    await act(() => vi.advanceTimersByTimeAsync(9000));
    expect(rows()).toEqual(['relay']);
    expect(state.query).toHaveBeenCalledOnce();
  });

  it('keeps the gateway visible and stops polling if the owner endpoint is missing', async () => {
    state.devices.mockReturnValue([gateway]);
    state.query.mockResolvedValue({ error: { status: 404 } });
    render();
    await settle();
    await act(() => vi.advanceTimersByTimeAsync(9000));
    expect(rows()).toEqual(['relay']);
    expect(state.query).toHaveBeenCalledOnce();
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
