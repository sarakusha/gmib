import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Novastar } from '/@common/novastar';

import type { WindowsTaurusAdapter, WindowsTaurusRouteStatus } from '/@common/windowsTaurusRoutes';
import WindowsTaurusRoutesDialog from '../dialogs/WindowsTaurusRoutesDialog';
import TaurusRoutesProvider from '../providers/TaurusRoutesProvider';
import NovastarToolbar from './NovastarToolbar';

const state = vi.hoisted(() => ({
  device: undefined as Novastar | undefined,
  selectedPath: undefined as string | undefined,
  remote: false,
  version: undefined as string | undefined,
  sessionVersion: undefined as string | undefined,
  pending: false,
  setMapping: vi.fn(),
  enqueueSnackbar: vi.fn(),
}));

vi.mock('../api/novastar', () => ({
  useNovastar: (path?: string) => ({
    novastar: path === state.device?.path ? state.device : undefined,
    isFetching: false,
  }),
  useReloadMutation: () => [vi.fn()],
  useSetMappingMutation: () => [state.setMapping, { isLoading: state.pending }],
}));
vi.mock('../store', () => ({ useSelector: (selector: () => unknown) => selector() }));
vi.mock('../store/selectors', () => ({
  selectCurrentDeviceId: () => state.selectedPath,
  selectSessionVersion: () => state.sessionVersion,
}));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: state.enqueueSnackbar }) }));
vi.mock('/@common/remote', () => ({
  get isRemoteSession() {
    return state.remote;
  },
  get version() {
    return state.version;
  },
}));

const device: Novastar = {
  path: 'classic',
  connected: true,
  isBusy: false,
  mappingEnabled: null,
};

describe('NovaStar cabinet numbering toolbar', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  const render = (novastar: Novastar, selectedPath = novastar.path) => {
    state.device = novastar;
    state.selectedPath = selectedPath;
    act(() => root.render(<NovastarToolbar />));
  };
  const mappingButton = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Номера кабинетов"]');
  const clickMapping = async () => {
    await act(() => {
      mappingButton()?.click();
      return Promise.resolve();
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    state.pending = false;
    state.remote = false;
    state.version = undefined;
    state.sessionVersion = undefined;
    state.setMapping.mockReturnValue({ unwrap: () => Promise.resolve() });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('uses the confirmed state of the selected device to enable and disable numbering', async () => {
    render(device);
    expect(mappingButton()?.getAttribute('aria-pressed')).toBe('false');
    expect(mappingButton()?.querySelector('svg')?.dataset.testid).toBe('PinOutlinedIcon');
    await clickMapping();
    expect(state.setMapping).toHaveBeenLastCalledWith({ path: 'classic', enabled: true });

    render({ ...device, path: 'other', mappingEnabled: true });
    expect(mappingButton()?.getAttribute('aria-pressed')).toBe('true');
    expect(mappingButton()?.querySelector('svg')?.dataset.testid).toBe('PinIcon');
    await clickMapping();
    expect(state.setMapping).toHaveBeenLastCalledWith({ path: 'other', enabled: false });
  });

  it('hides the control after switching from a NovaStar to a NiBUS device', () => {
    render(device);
    expect(mappingButton()).not.toBeNull();
    render(device, 'nibus-device');
    expect(mappingButton()).toBeNull();
  });

  it('hides the control for a Taurus path', () => {
    render({ ...device, path: 'taurus:123456' });
    expect(mappingButton()).toBeNull();
  });

  it.each([
    [false, undefined, true],
    [true, '5.8.0', false],
    [true, '5.8.1', true],
    [true, '5.9.0', true],
  ] as const)(
    'uses the Taurus login for mapping on remote=%s version=%s',
    async (remote, version, supported) => {
      state.remote = remote;
      state.version = version;
      const player = {
        ...device,
        path: 'taurus:123456',
        taurus: { authenticated: true, ethernetConnectionId: 'login' } as Novastar['taurus'],
      };
      render(player);
      expect(Boolean(mappingButton())).toBe(supported);
      if (supported) {
        await clickMapping();
        expect(state.setMapping).toHaveBeenCalledWith({
          path: player.path,
          connectionId: 'login',
          enabled: true,
        });
      }
    },
  );

  it('hides the control when a remote snapshot from an older proxy omits mapping state', () => {
    state.remote = true;
    state.version = '5.8.0';
    const snapshot = { ...device };
    delete snapshot.mappingEnabled;
    render(snapshot);
    expect(mappingButton()).toBeNull();
  });

  it.each([
    ['5.7.9', false],
    ['5.8.0', true],
    ['5.8.1', true],
  ])('checks remote host version %s before exposing the control', (version, expected) => {
    state.remote = true;
    state.version = version;
    render(device);
    expect(Boolean(mappingButton())).toBe(expected);
  });

  it('uses the connected host version when the window URL omits it', () => {
    state.remote = true;
    state.sessionVersion = '5.7.8';
    render(device);
    expect(mappingButton()).toBeNull();
    state.sessionVersion = '5.8.0';
    render(device);
    expect(mappingButton()).not.toBeNull();
  });

  it('disables the control while disconnected or pending', async () => {
    render({ ...device, connected: false });
    expect(mappingButton()?.disabled).toBe(true);
    await clickMapping();
    state.pending = true;
    render(device);
    expect(mappingButton()?.disabled).toBe(true);
    await clickMapping();
    expect(state.setMapping).not.toHaveBeenCalled();
  });

  it('reports an unavailable endpoint and preserves the confirmed state', async () => {
    const error = Object.assign(new Error('Unknown endpoint'), { status: 404 });
    state.setMapping.mockReturnValue({ unwrap: () => Promise.reject(error) });
    render({ ...device, mappingEnabled: true });
    await clickMapping();
    expect(state.enqueueSnackbar).toHaveBeenCalledWith(
      'Управление номерами кабинетов недоступно на этом хосте',
      { variant: 'error' },
    );
    expect(mappingButton()?.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('Taurus USB routes in the properties toolbar', () => {
  const device: Novastar = {
    path: 'taurus:AB1234',
    connected: true,
    isBusy: false,
    taurus: {
      address: '192.169.233.10',
      port: 16606,
      serialNumber: 'AB1234',
      platform: 'Taurus',
      productName: 'TB60',
      aliasName: 'Test',
      width: 128,
      height: 128,
      authenticated: false,
      passwordRequired: true,
    },
  };
  const adapter: WindowsTaurusAdapter = {
    serialNumber: 'ab1234',
    deviceId: 'USB parent',
    confirmedTaurus: true,
    interfaceAlias: 'Ethernet 3',
    interfaceIndex: 8,
    interfaceGuid: 'original',
    protection: 'missing',
    defaultRoutes: [],
    dnsServers: [],
  };
  const inspect = vi.fn<() => Promise<WindowsTaurusRouteStatus>>();
  const usbButton = () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="USB-сеть Taurus"]');
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const render = async (
    adapters: WindowsTaurusAdapter[],
    platform: 'win32' | 'linux' = 'win32',
    hasOtherDefaultRoute = true,
  ) => {
    inspect.mockResolvedValue({
      supported: true,
      elevated: false,
      platform,
      adapters,
      hasOtherDefaultRoute,
    });
    await act(() => {
      root.render(
        <TaurusRoutesProvider>
          <NovastarToolbar />
          <WindowsTaurusRoutesDialog
            connectionState={JSON.stringify([adapters, platform, hasOtherDefaultRoute])}
          />
        </TaurusRoutesProvider>,
      );
      return Promise.resolve();
    });
  };
  const click = (button?: HTMLButtonElement | null) =>
    act(() => {
      button?.click();
      return Promise.resolve();
    });

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('windowsTaurusRoutes', { isSupportedPlatform: true, inspect });
    state.device = device;
    state.selectedPath = device.path;
    state.remote = false;
    inspect.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });
  it('only opens the chosen USB device, then hides its icon when Windows protection is active', async () => {
    const other = {
      ...adapter,
      deviceId: 'another USB parent',
      serialNumber: 'xyz',
      interfaceAlias: 'Ethernet 7',
    };
    await render([other, adapter]);
    expect(usbButton()).not.toBeNull();
    const later = [...document.querySelectorAll('button')].find(
      button => button.textContent === 'Позже',
    );
    expect(later).toBeDefined();
    await click(later);
    await click(usbButton());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Ethernet 3');
    expect(document.body.textContent).not.toContain('Ethernet 7');
    expect(inspect).toHaveBeenCalledTimes(2);
    await render([
      other,
      {
        ...adapter,
        protection: 'enabled',
        autoEnabled: true,
        defaultRoutes: [{ nextHop: '192.169.233.10', metric: 0 }],
      },
    ]);
    expect(usbButton()).toBeNull();
  });
  it.each(['win32', 'linux'] as const)(
    'hides all USB prompts on %s when Taurus is the only gateway',
    async platform => {
      const usb = {
        ...adapter,
        selectedForInternet: true,
        defaultRoutes: [{ nextHop: '192.169.233.10', metric: 0 }],
      };
      await render([usb], platform, false);
      expect(usbButton()).toBeNull();
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(document.body.textContent).not.toContain('Подробнее');
      await render([usb], platform, true);
      expect(usbButton()).not.toBeNull();
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      await render([usb], platform, false);
      expect(usbButton()).toBeNull();
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await render([usb], platform, true);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    },
  );
  it('ignores a partial serial, unconfirmed or ambiguous devices, missing USB and unknown Windows status', async () => {
    for (const adapters of [
      [],
      [{ ...adapter, serialNumber: '1234' }],
      [{ ...adapter, confirmedTaurus: false }],
      [adapter, { ...adapter, deviceId: 'duplicate' }],
      [{ ...adapter, protection: 'unknown' as const }],
    ]) {
      await render(adapters);
      expect(usbButton()).toBeNull();
    }
  });
  it('shows Linux protection for a missing rule or a live default, not for a protected kiosk', async () => {
    const protectedAdapter = { ...adapter, protection: 'enabled' as const };
    await render([adapter], 'linux');
    expect(usbButton()).not.toBeNull();
    await render([protectedAdapter], 'linux');
    expect(usbButton()).toBeNull();
    await render(
      [{ ...protectedAdapter, defaultRoutes: [{ nextHop: '192.169.233.10', metric: 0 }] }],
      'linux',
    );
    expect(usbButton()).not.toBeNull();
  });
  it('never inspects remote hosts or exposes their local adapters', async () => {
    state.remote = true;
    await render([adapter]);
    expect(usbButton()).toBeNull();
    expect(inspect).not.toHaveBeenCalled();
  });
});
