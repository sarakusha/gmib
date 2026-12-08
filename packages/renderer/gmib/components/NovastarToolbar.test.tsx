import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Novastar } from '/@common/novastar';

import NovastarToolbar from './NovastarToolbar';

const state = vi.hoisted(() => ({
  device: undefined as Novastar | undefined,
  selectedPath: undefined as string | undefined,
  remote: false,
  version: undefined as string | undefined,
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
vi.mock('../store/selectors', () => ({ selectCurrentDeviceId: () => state.selectedPath }));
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
