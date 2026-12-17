import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ToolbarProvider, { useToolbar } from '../providers/ToolbarProvider';

import NovastarTelemetryTab from './NovastarTelemetryTab';

import type { Novastar, Screen } from '/@common/novastar';

const mock = vi.hoisted(() => ({
  remote: false,
  version: undefined as string | undefined,
  read: vi.fn(),
  start: vi.fn(),
  startTelemetry: vi.fn(),
  cancelTelemetry: vi.fn(),
}));
vi.mock('../api/classicConfiguration', () => ({
  useDiagnoseClassicEthernetMutation: () => [mock.read],
  useStartClassicEthernetMutation: () => [mock.start],
}));
vi.mock('../api/novastar', () => ({
  useStartTelemetryMutation: () => [mock.startTelemetry],
  useCancelTelemetryMutation: () => [mock.cancelTelemetry],
}));
vi.mock('../store', () => ({ useSelector: (selector: () => unknown) => selector() }));
vi.mock('../store/selectors', () => ({
  selectCurrentTab: () => 'devices',
  selectSessionVersion: () => mock.version,
  selectNovastarTelemetry: () => undefined,
}));
vi.mock('/@common/remote', () => ({
  get isRemoteSession() {
    return mock.remote;
  },
  version: undefined,
}));
vi.mock('@novastar/screen/getScreenLocation', () => ({
  getScreenLocation: () => ({ cols: 1, rows: 1 }),
}));
vi.mock('./ModuleInfo', () => ({ default: () => null }));

function Toolbar() {
  const [toolbar] = useToolbar();
  return <div role="toolbar">{toolbar}</div>;
}

const device: Novastar = {
  path: 'usb',
  connected: true,
  isBusy: false,
  configurationId: 'connection',
  screens: [{ info: {} } as Screen],
};
const first = { sender: 0, port: 0, receivingCard: 0 };
const second = { ...first, receivingCard: 1 };
const third = { ...first, receivingCard: 2 };
const report = (value = 0, revision = 'layout') => ({
  revision,
  cards: [
    { target: first, status: 'ok', bitErrors: { outcome: 'ok', value } },
    { target: second, status: 'ok', bitErrors: { outcome: 'unavailable', marker: 0xff } },
    { target: third, status: 'timeout' },
  ],
  screens: [
    {
      width: 300,
      height: 100,
      cards: 3,
      ports: [0],
      cabinets: [first, second, third].map((target, i) => ({
        ...target,
        x: i * 100,
        y: 0,
        width: 100,
        height: 100,
      })),
    },
  ],
});
const result = (value: unknown) => ({ unwrap: () => Promise.resolve(value), abort: vi.fn() });
const button = (label: string) =>
  Array.from(document.querySelectorAll('button')).find(
    node => node.textContent?.trim() === label || node.getAttribute('aria-label') === label,
  );
const click = async (label: string) => {
  const element =
    button(label) ?? document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!element || element.disabled) throw new Error(`Unavailable control: ${label}`);
  await act(() => {
    element.click();
    return Promise.resolve();
  });
};

describe('Classic Ethernet diagnostics', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const render = (overrides: Partial<Novastar> = {}, selected = true) =>
    act(() =>
      root.render(
        <ToolbarProvider>
          <Toolbar />
          <NovastarTelemetryTab device={{ ...device, ...overrides }} selected={selected} />
        </ToolbarProvider>,
      ),
    );

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    mock.remote = false;
    mock.version = undefined;
    mock.read.mockReturnValue(result(report()));
    mock.start.mockReturnValue(result({ started: 1 }));
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('only offers diagnostics on supported, connected Classic screens and polls on demand', () => {
    mock.remote = true;
    mock.version = '5.8.0';
    render();
    expect(button('Связь Ethernet')).toBeUndefined();
    mock.version = '5.8.1';
    render();
    const toolbar = container.querySelector('[role="toolbar"]');
    expect(toolbar?.querySelector('button[aria-label="Связь Ethernet"]')).toBe(
      button('Связь Ethernet'),
    );
    expect(button('Связь Ethernet')?.textContent).toBe('');
    expect(container.querySelectorAll('button[aria-label="Связь Ethernet"]')).toHaveLength(1);
    expect(button('Запустить опрос модулей')).toBeDefined();
    mock.version = '5.9.0';
    render({ isBusy: true });
    expect(button('Связь Ethernet')?.disabled).toBe(true);
    render({}, false);
    expect(button('Связь Ethernet')).toBeUndefined();
    for (const props of [
      { connected: false },
      { taurus: {} as Novastar['taurus'] },
      { screens: [] },
      { configurationId: undefined },
    ]) {
      render(props);
      expect(button('Связь Ethernet')).toBeUndefined();
    }
    expect(mock.read).not.toHaveBeenCalled();
  });

  it('uses the authenticated Taurus session on supported hosts without requiring Classic screens', async () => {
    const taurus = { authenticated: true, ethernetConnectionId: 'player-login' } as NonNullable<
      Novastar['taurus']
    >;
    const player = { path: 'taurus:1234', screens: [], taurus };
    for (const props of [
      { connected: false },
      { taurus: { ...taurus, authenticated: false } },
      { taurus: { ...taurus, ethernetConnectionId: undefined } },
    ]) {
      render({ ...player, ...props });
      expect(button('Связь Ethernet')).toBeUndefined();
    }
    mock.remote = true;
    mock.version = '5.8.0';
    render(player);
    expect(button('Связь Ethernet')).toBeUndefined();
    for (const version of ['5.8.1', '5.9.0']) {
      mock.version = version;
      render(player);
      expect(button('Связь Ethernet')?.disabled).toBe(false);
    }
    mock.remote = false;
    mock.version = undefined;
    render({ ...player, isBusy: true });
    expect(button('Связь Ethernet')?.disabled).toBe(true);
    render(player);
    expect(mock.read).not.toHaveBeenCalled();
    await click('Связь Ethernet');
    expect(mock.read).toHaveBeenCalledWith({ path: player.path, connectionId: 'player-login' });
    await click('Контроллер 1, порт 1, карта 1');
    await click('Новый замер (1)');
    render({ ...player, taurus: { ...taurus, ethernetConnectionId: 'new-login' } });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mock.start).not.toHaveBeenCalled();
  });

  it('keeps the dialog open as the device reports progress and cancels on tab exit', async () => {
    const abort = vi.fn();
    mock.read.mockReturnValueOnce({ unwrap: () => new Promise(() => {}), abort });
    render();
    await click('Связь Ethernet');
    render({ isBusy: true, cardProgress: { phase: 'read', card: 2, total: 3, percent: 33 } });
    expect(document.body.textContent).toContain('карта 2 из 3');
    expect(mock.read).toHaveBeenCalledOnce();
    expect(abort).not.toHaveBeenCalled();
    render({}, false);
    expect(abort).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('distinguishes zero, no counter and no card, with an optional map and help', async () => {
    render();
    await click('Связь Ethernet');
    expect(mock.read).toHaveBeenCalledWith({ path: 'usb', connectionId: 'connection' });
    expect(document.body.textContent).toContain('На связи 2 из 3');
    expect(
      Array.from(document.querySelectorAll('tbody tr'), row => row.lastElementChild?.textContent),
    ).toEqual(['0', 'Нет данных', '—']);
    expect(document.body.textContent).toContain('Нет ответа');
    expect(document.querySelector('svg[role="img"]')).toBeNull();
    await click('Схема');
    expect(document.querySelectorAll('svg[role="img"] rect')).toHaveLength(3);
    await click('Скрыть схему');
    await click('О диагностике Ethernet');
    expect(document.body.textContent).toContain('прирост ошибок');
    mock.read.mockReturnValueOnce(result(report(4)));
    await click('Проверить');
    expect(document.body.textContent).toContain('4 (+4)');
    mock.read.mockReturnValueOnce(result(report(8, 'new layout')));
    await click('Проверить');
    expect(document.body.textContent).not.toContain('(+4)');
    expect(mock.start).not.toHaveBeenCalled();
  });

  it('requires confirmation, sends only selected cards and starts a fresh comparison', async () => {
    render();
    await click('Связь Ethernet');
    expect(button('Новый замер')?.disabled).toBe(true);
    expect(document.querySelectorAll('input[aria-label^="Контроллер"]')).toHaveLength(2);
    await click('Контроллер 1, порт 1, карта 1');
    await click('Новый замер (1)');
    await click('Отмена');
    expect(mock.start).not.toHaveBeenCalled();
    await click('Новый замер (1)');
    mock.read.mockReturnValueOnce(result(report(2)));
    await click('Обнулить и начать');
    expect(mock.start.mock.calls).toEqual([
      [
        {
          path: 'usb',
          connectionId: 'connection',
          targets: [first],
          expectedRevision: 'layout',
          confirmReset: true,
        },
      ],
    ]);
    expect(mock.read).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).not.toContain('(+2)');
  });

  it('omits selection and map for a single card and never retries a lost reset', async () => {
    mock.read.mockReturnValue(result({ revision: 'layout', cards: [report().cards[1]] }));
    mock.start.mockReturnValue({ unwrap: () => Promise.reject(new Error('No response')) });
    render();
    await click('Связь Ethernet');
    expect(button('Схема')).toBeUndefined();
    expect(document.querySelector('input[type="checkbox"]')).toBeNull();
    await click('Новый замер');
    await click('Обнулить и начать');
    expect(document.body.textContent).toContain('могли сброситься');
    await click('Проверить');
    expect(mock.start).toHaveBeenCalledOnce();
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it('cancels the active check and ignores a late reply after reopening', async () => {
    let finish!: (value: unknown) => void;
    const pending = new Promise(resolve => {
      finish = resolve;
    });
    const abort = vi.fn();
    mock.read.mockReturnValueOnce({ unwrap: () => pending, abort });
    render();
    await click('Связь Ethernet');
    await click('Отменить');
    expect(abort).toHaveBeenCalledOnce();
    mock.read.mockReturnValueOnce({
      unwrap: () => Promise.reject(Object.assign(new Error(), { status: 404 })),
    });
    await click('Связь Ethernet');
    await act(async () => {
      finish(report());
      await pending;
    });
    expect(document.body.textContent).toContain('Диагностика недоступна');
    expect(button('Новый замер')).toBeUndefined();
  });
});
