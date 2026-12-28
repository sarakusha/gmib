import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Novastar } from '/@common/novastar';
import { type CabinetInfo, NovastarSelector } from '/@common/helpers';
import type {
  CabinetTestRequest,
  ScanUpdate,
  ScreenScanRequest,
} from '/@common/novastarScreenCheck';
import ToolbarProvider, { useToolbar } from '../providers/ToolbarProvider';
import NovastarTabs from './NovastarTabs';

const mock = vi.hoisted(() => ({
  remote: false,
  tab: 'devices',
  scan: vi.fn<
    (request: ScreenScanRequest & { onProgress?: (update: ScanUpdate) => void }) => unknown
  >(),
  scanning: false,
  version: '5.8.5',
  telemetry: vi.fn(),
  snapshot: vi.fn<() => unknown>(),
  cancelTelemetry: vi.fn(),
  reset: vi.fn(),
  test: vi.fn<(request: CabinetTestRequest) => unknown>(),
  stop: vi.fn(),
}));
vi.mock('../api/classicConfiguration', () => ({
  useStartClassicEthernetMutation: () => [mock.reset, { isLoading: false }],
}));
vi.mock('../api/novastarScreenCheck', () => ({
  useScanScreenMutation: () => [mock.scan, { isLoading: mock.scanning }],
  useTestCabinetMutation: () => [mock.test],
  useStopCabinetTestMutation: () => [mock.stop],
}));
vi.mock('../store', () => ({ useSelector: (selector: () => unknown) => selector() }));
vi.mock('../store/selectors', () => ({
  selectCurrentTab: () => mock.tab,
  selectSessionVersion: () => mock.version,
  selectNovastarTelemetry: () => mock.snapshot(),
}));
vi.mock('/@common/remote', () => ({
  get isRemoteSession() {
    return mock.remote;
  },
  version: undefined,
}));
vi.mock('./NovastarDeviceTab', () => ({ default: () => null }));
vi.mock('./ClassicEthernetDiagnostics', () => ({ default: () => null }));
vi.mock('../api/novastar', () => ({
  useStartTelemetryMutation: () => [mock.telemetry, {}],
  useCancelTelemetryMutation: () => [mock.cancelTelemetry],
}));
vi.mock('./ClassicConfigurationTab', () => ({ default: () => null }));
vi.mock('./TaurusConfigurationTab', () => ({ default: () => null }));

const device: Novastar = {
  path: '/USB@0-1.2',
  connected: true,
  isBusy: false,
  configurationId: 'connection',
  screenCheckAvailable: true,
};
const target = { sender: 0, port: 0, receivingCard: 0 };
const absent = { ...target, receivingCard: 1 };
const report = {
  groupTestAvailable: true,
  scanId: 'scan',
  revision: 'layout',
  summary: {
    senders: 1,
    respondingSenders: 1,
    expectedCards: 2,
    respondingCards: 1,
    ports: [
      {
        sender: 0,
        port: 0,
        expectedCards: 2,
        respondingCards: 1,
        bitErrors: [{ receivingCard: 0, delta: 3 }],
        suspectedBreak: { after: 0, firstMissing: 1 },
      },
    ],
  },
  cards: [
    { target, status: 'ok', bitErrors: { outcome: 'ok', value: 5 } },
    { target: absent, status: 'timeout' },
  ],
  screens: [
    [target, absent].map((item, index) => ({
      ...item,
      card: item.receivingCard,
      left: index * 128,
      top: 0,
      column: index,
      row: 0,
      screen: 0,
      modelId: index === 0 ? 0x4508 : undefined,
      status:
        index === 0
          ? {
              tempInfoInScanCard: { IsValid: 1, Value: 27 },
              voltageInfoInScanCard: { IsValid: 1, Value: 3.4 },
            }
          : null,
    })),
  ],
};
function Toolbar() {
  const [toolbar] = useToolbar();
  return <div role="toolbar">{toolbar}</div>;
}
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = (overrides: Partial<Novastar> = {}) =>
  act(() =>
    root.render(
      <ToolbarProvider>
        <Toolbar />
        <NovastarTabs device={{ ...device, ...overrides }} />
      </ToolbarProvider>,
    ),
  );
const button = (label: string) =>
  [...document.querySelectorAll('button')].find(
    el => el.textContent === label || el.getAttribute('aria-label') === label,
  );
const click = async (label: string) =>
  act(() => {
    const element = button(label);
    if (!element || element.disabled) throw new Error('Unavailable: ' + label);
    element.click();
    return Promise.resolve();
  });
beforeEach(() => {
  vi.resetAllMocks();
  mock.scanning = false;
  mock.remote = false;
  mock.version = '5.8.5';
  mock.tab = 'devices';
  mock.scan.mockReturnValue({ unwrap: () => Promise.resolve(report) });
  mock.stop.mockReturnValue({ unwrap: () => Promise.resolve() });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('enables models by default and allows the operator to disable model reads', async () => {
  render();
  await click('Диагностика');
  await click('Запустить опрос модулей');
  expect(mock.scan.mock.calls[0][0].selectors).toEqual([
    NovastarSelector.Temperature,
    NovastarSelector.Voltage,
    NovastarSelector.Model,
  ]);
  expect(container.textContent).toContain('A5S × 1');
  await click('Задать переменные');
  const checkbox = document.querySelector<HTMLInputElement>('input[name="Модель"]');
  expect(checkbox?.checked).toBe(true);
  act(() => checkbox?.click());
  await click('Сохранить');
  expect(container.textContent).not.toContain('A5S');
  await click('Запустить опрос модулей');
  expect(mock.scan.mock.calls[1][0].selectors).toEqual([
    NovastarSelector.Temperature,
    NovastarSelector.Voltage,
  ]);
});

it.each([
  [false, undefined, true],
  [true, undefined, false],
  [true, '5.8.5', false],
  [true, '5.9.0', true],
  [true, '6.0.0', true],
] as const)(
  'gates telemetry models for remote=%s and host %s',
  async (remote, version, supported) => {
    mock.remote = remote;
    mock.version = version ?? '';
    render({ screenCheckAvailable: false });
    await click('Диагностика');
    await click('Запустить опрос модулей');
    const selectors = [NovastarSelector.Temperature, NovastarSelector.Voltage];
    if (supported) selectors.push(NovastarSelector.Model);
    expect(mock.telemetry).toHaveBeenCalledExactlyOnceWith({ path: device.path, selectors });
    await click('Задать переменные');
    const model = document.querySelector<HTMLInputElement>('input[name="Модель"]');
    if (supported) expect(model?.checked).toBe(true);
    else expect(model).toBeNull();
  },
);

it('limits tests to connected Classic devices in a local session with the preview API', async () => {
  render();
  await click('Диагностика');
  expect(button('Тест RGB')).toBeDefined();
  for (const props of [
    { connected: false },
    { screenCheckAvailable: undefined },
    { configurationId: undefined },
    { taurus: {} as Novastar['taurus'] },
  ]) {
    render(props);
    expect(button('Диагностика')).toBeDefined();
    expect(button('Тест RGB')).toBeUndefined();
  }
  render();
  expect(button('Тест RGB')).toBeDefined();
  mock.remote = true;
  render();
  expect(button('Диагностика')).toBeDefined();
  expect(button('Тест RGB')).toBeUndefined();
  expect(mock.scan).not.toHaveBeenCalled();
});

async function open() {
  render();
  await click('Диагностика');
  expect(mock.scan).not.toHaveBeenCalled();
  await click('Запустить опрос модулей');
}

it('shows port hints, selects by physical address and does not send patterns on selection', async () => {
  await open();
  expect(container.textContent).toContain('между картами 1 и 2');
  const icon = container.querySelector('[role="img"][aria-label="Ошибки Ethernet — 5 (+3)"]');
  expect(icon?.previousElementSibling?.textContent).toBe('3,4 В');
  const ethernetIcon = '[data-testid="SettingsEthernetIcon"]';
  expect(icon?.querySelector(ethernetIcon)).toBeTruthy();
  expect(button('Новый замер Ethernet')?.querySelector(ethernetIcon)).toBeTruthy();
  expect(container.textContent).not.toContain('Ошибки Ethernet —');
  expect(container.textContent).toContain('27 °C');
  expect(container.querySelector('[role="combobox"]')).toBeNull();
  const cards = container.querySelectorAll('button[aria-label^="Порт "][aria-pressed]');
  expect(cards).toHaveLength(2);
  expect(cards[0].getAttribute('aria-pressed')).toBe('true');
  expect(getComputedStyle(cards[1]).color).not.toBe(getComputedStyle(cards[0]).color);
  expect(getComputedStyle(cards[1]).borderLeftColor).not.toBe(
    getComputedStyle(cards[0]).borderLeftColor,
  );
  act(() => {
    cards[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  expect(container.textContent).toContain('Нет ответа');
  expect(button('Тест RGB')?.disabled).toBe(true);
  act(() => {
    cards[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  expect(mock.test).not.toHaveBeenCalled();
  const pending = Promise.withResolvers<{ stopped: boolean }>();
  mock.test.mockReturnValue({ unwrap: () => pending.promise });
  const highlight = button('Подсветить');
  await click('Подсветить');
  expect(button('Остановить')).toBe(highlight);
  expect(highlight?.querySelector('[data-testid="StopIcon"]')).toBeTruthy();
  expect(highlight?.parentElement?.querySelector('[role="progressbar"]')).toBeTruthy();
  expect(container.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
  for (const label of [
    'Задать переменные',
    'Запустить опрос модулей',
    'Новый замер Ethernet',
    'Весь экран',
  ])
    expect(button(label)?.disabled).toBe(true);
  expect(mock.test).toHaveBeenCalledWith(
    expect.objectContaining({ card: '0/0/0', scanId: 'scan', pattern: 'identify' }),
  );
  await act(() => {
    pending.resolve({ stopped: false });
    return pending.promise;
  });
  expect(container.textContent).not.toContain('Исходный режим восстановлен');
  expect(button('Подсветить')).toBe(highlight);
  expect(container.querySelector('[role="progressbar"]')).toBeNull();
});

const clickMode = 'Тест по клику на кабинет';
const firstCard = 'Порт 1 · Карта 1';
const secondCard = 'Порт 1 · Карта 2';
const thirdCard = 'Порт 1 · Карта 3';
const pressed = (label: string) => button(label)?.getAttribute('aria-pressed');

it('explains the modes in separate receiving card help sections before a scan', async () => {
  render();
  await click('Диагностика');
  await click('Справка — Приёмные карты');
  const help = document.querySelector('[role="dialog"][aria-label="Справка — Приёмные карты"]');
  expect([...help!.querySelectorAll('strong')].map(el => el.textContent)).toEqual([
    'Один кабинет',
    clickMode,
    'Весь экран',
    'Оба режима',
    'Ошибки Ethernet',
  ]);
  expect(help?.textContent).toContain('Для остановки нажмите на активную карту');
  expect(mock.scan).not.toHaveBeenCalled();
});

async function openThreeCards(pinned = true) {
  const targets = [target, absent, { ...target, receivingCard: 2 }];
  mock.scan.mockReturnValue({
    unwrap: () =>
      Promise.resolve({
        ...report,
        summary: { ...report.summary, expectedCards: 3, respondingCards: 3, ports: [] },
        cards: targets.map(t => ({ target: t, status: 'ok' })),
        screens: [
          targets.map(t => ({
            ...report.screens[0][0],
            ...t,
            card: t.receivingCard,
            column: t.receivingCard,
          })),
        ],
      }),
  });
  await open();
  if (pinned) await click(clickMode);
}

it('selects the whole screen for one shared test and returns to a single card on a grid click', async () => {
  mock.test.mockReturnValue({ unwrap: () => Promise.resolve({ stopped: false }) });
  await openThreeCards(false);
  await click('Весь экран');
  expect(pressed('Весь экран')).toBe('true');
  for (const card of [firstCard, secondCard, thirdCard]) expect(pressed(card)).toBe('true');
  expect(mock.test).not.toHaveBeenCalled();
  await click('Тест RGB');
  expect(mock.test).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ pattern: 'rgb', card: '0/0/0', groupScreen: 0 }),
  );
  await click(secondCard);
  expect(pressed('Весь экран')).toBe('false');
  await click('Подсветить');
  expect(mock.test.mock.calls[1][0]).not.toHaveProperty('groupScreen');
  expect(mock.test.mock.calls[1][0].card).toBe('0/0/1');
});

it('walks one screen from the clicked cell in grid order, skipping offline cards and wrapping once', async () => {
  const targets = [
    target,
    absent,
    { ...target, receivingCard: 2 },
    { ...target, receivingCard: 3 },
    { ...target, port: 1 },
  ];
  const cells = targets.map((t, i) => ({
    ...report.screens[0][0],
    ...t,
    card: t.receivingCard,
    column: [0, 1, 3, 2, 0][i],
    screen: i === 4 ? 1 : 0,
  }));
  mock.scan.mockReturnValue({
    unwrap: () =>
      Promise.resolve({
        ...report,
        cards: targets.map((t, i) => ({ target: t, status: i === 1 ? 'timeout' : 'ok' })),
        screens: [cells.slice(0, 4), cells.slice(4)],
      }),
  });
  mock.test.mockReturnValue({ unwrap: () => Promise.resolve({ stopped: false }) });
  await open();
  await click(clickMode);
  await click('Весь экран');
  await click('Линии');
  expect(pressed('Весь экран')).toBe('true');
  expect(pressed(clickMode)).toBe('true');
  expect(
    container.querySelectorAll('[aria-label="Тесты кабинетов"] [aria-pressed="true"]'),
  ).toHaveLength(1);
  await click('Порт 1 · Карта 4');
  const requests = mock.test.mock.calls.map(([request]) => request);
  expect(requests.map(r => r.card)).toEqual(['0/0/3', '0/0/2', '0/0/0']);
  expect(requests.every(r => r.pattern === 'lines' && !('groupScreen' in r))).toBe(true);
  expect(new Set(requests.map(r => r.operationId)).size).toBe(3);
  expect(pressed('Весь экран')).toBe('true');
  expect(pressed('Линии')).toBe('true');
});

it('stops the entire walk by clicking its current card and does not run the remaining cards', async () => {
  const pending = Promise.withResolvers<{ stopped: boolean }>();
  mock.test
    .mockReturnValueOnce({ unwrap: () => Promise.resolve({ stopped: false }) })
    .mockReturnValueOnce({ unwrap: () => pending.promise });
  await openThreeCards();
  await click('Весь экран');
  await click(secondCard);
  expect(pressed(thirdCard)).toBe('true');
  expect(button(thirdCard)?.querySelector('[role="progressbar"]')).toBeTruthy();
  await click(thirdCard);
  await act(() => {
    pending.resolve({ stopped: true });
    return pending.promise;
  });
  expect(mock.test).toHaveBeenCalledTimes(2);
  expect(mock.stop).toHaveBeenCalledOnce();
  expect(button(thirdCard)?.querySelector('[role="progressbar"]')).toBeNull();
});

it('keeps individual cabinet tests available without group support', async () => {
  mock.scan.mockReturnValue({
    unwrap: () => Promise.resolve({ ...report, groupTestAvailable: false }),
  });
  await open();
  expect(button('Весь экран')).toBeUndefined();
  expect(button('Тест RGB')?.disabled).toBe(false);
});

it('pins one pattern without sending it until a click and keeps it after timeout', async () => {
  mock.test.mockReturnValue({ unwrap: () => Promise.resolve({ stopped: false }) });
  await open();
  expect(pressed(clickMode)).toBe('false');
  await click(clickMode);
  expect(pressed(clickMode)).toBe('true');
  expect(pressed('Подсветить')).toBe('true');
  await click('Тест RGB');
  expect(pressed('Подсветить')).toBe('false');
  expect(pressed('Тест RGB')).toBe('true');
  await click(secondCard);
  await click('Запустить опрос модулей');
  expect(mock.test).not.toHaveBeenCalled();
  await click(firstCard);
  expect(pressed('Тест RGB')).toBe('true');
  await click(firstCard);
  expect(mock.test).toHaveBeenCalledTimes(2);
  expect(mock.test).toHaveBeenLastCalledWith(
    expect.objectContaining({ card: '0/0/0', pattern: 'rgb' }),
  );
  await click(clickMode);
  await click(firstCard);
  expect(mock.test).toHaveBeenCalledTimes(2);
  await click('Линии');
  expect(mock.test).toHaveBeenLastCalledWith(expect.objectContaining({ pattern: 'lines' }));
});

it('waits for restoration and tests only the last clicked cabinet even while the controller is busy', async () => {
  const first = Promise.withResolvers<{ stopped: boolean }>();
  mock.test
    .mockReturnValueOnce({ unwrap: () => first.promise })
    .mockReturnValue({ unwrap: () => Promise.resolve({ stopped: false }) });
  await openThreeCards();
  await click('Линии');
  await click(firstCard);
  const initial = mock.test.mock.calls[0][0];
  render({ isBusy: true });
  expect(button('Остановить')).toBeUndefined();
  expect(button(firstCard)?.querySelector('[role="progressbar"]')).toBeTruthy();
  await click(secondCard);
  await click(thirdCard);
  expect(button(firstCard)?.querySelector('[role="progressbar"]')).toBeTruthy();
  expect(button(thirdCard)?.querySelector('[role="progressbar"]')).toBeNull();
  expect(pressed(thirdCard)).toBe('true');
  expect(pressed('Линии')).toBe('true');
  expect(mock.stop).toHaveBeenCalledExactlyOnceWith({
    path: device.path,
    connectionId: device.configurationId,
    operationId: initial.operationId,
  });
  expect(mock.test).toHaveBeenCalledTimes(1);
  await act(() => {
    first.resolve({ stopped: true });
    return first.promise;
  });
  expect(mock.test).toHaveBeenCalledTimes(2);
  const next = mock.test.mock.calls[1][0];
  expect(next).toMatchObject({ pattern: 'lines', card: '0/0/2', scanId: 'scan' });
  expect(next.operationId).not.toBe(initial.operationId);
  expect(button(thirdCard)?.disabled).toBe(true);
  render({ isBusy: false });
  expect(button(thirdCard)?.disabled).toBe(false);
});

it('stops a pinned test from the running cell and restores its Ethernet indicator', async () => {
  const pending = Promise.withResolvers<{ stopped: boolean }>();
  mock.test.mockReturnValue({ unwrap: () => pending.promise });
  await open();
  await click(clickMode);
  await click(firstCard);
  const card = button(firstCard);
  expect(card?.getAttribute('aria-description')).toBe('Остановить тест');
  expect(card?.querySelector('[data-testid="StopIcon"]')).toBeTruthy();
  expect(card?.querySelector('[aria-label="Подсветка белым"]')).toBeTruthy();
  expect(container.querySelector('[role="toolbar"] [role="progressbar"]')).toBeNull();
  await click(firstCard);
  expect(mock.stop).toHaveBeenCalledOnce();
  expect(card?.querySelector('[aria-label="Возвращаем исходный режим"]')).toBeTruthy();
  await act(() => {
    pending.resolve({ stopped: true });
    return pending.promise;
  });
  expect(mock.test).toHaveBeenCalledOnce();
  expect(pressed('Подсветить')).toBe('true');
  expect(card?.querySelector('[role="progressbar"]')).toBeNull();
  expect(card?.querySelector('[data-testid="SettingsEthernetIcon"]')).toBeTruthy();
});

it.each([firstCard, clickMode, 'Тест RGB', 'Свойства'])(
  'cancels the pending switch on %s',
  async label => {
    const first = Promise.withResolvers<{ stopped: boolean }>();
    const abort = vi.fn();
    mock.test.mockReturnValue({ unwrap: () => first.promise, abort });
    await openThreeCards();
    await click(firstCard);
    await click(secondCard);
    await click(label);
    await act(() => {
      first.resolve({ stopped: true });
      return first.promise;
    });
    expect(mock.test).toHaveBeenCalledTimes(1);
    expect(mock.stop).toHaveBeenCalledTimes(1);
    if (label === 'Свойства') {
      expect(abort).toHaveBeenCalledOnce();
      await click('Диагностика');
      expect(pressed(clickMode)).toBe('false');
    } else {
      expect(pressed(clickMode)).toBe(String(label !== clickMode));
      if (label === 'Тест RGB') expect(pressed(label)).toBe('true');
    }
  },
);

it('disarms click testing and drops the pending cabinet if restoration failed', async () => {
  const first = Promise.withResolvers<never>();
  mock.test.mockReturnValue({ unwrap: () => first.promise });
  await openThreeCards();
  await click(firstCard);
  await click(secondCard);
  await act(() => {
    first.reject({ data: { message: 'Возврат не подтверждён' } });
    return Promise.resolve();
  });
  expect(mock.test).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain('Возврат не подтверждён');
  expect(pressed(clickMode)).toBe('false');
  expect(button(clickMode)?.disabled).toBe(true);
});

it('switches toolbar tests in place after restoration and stops the replacement on a repeat click', async () => {
  const first = Promise.withResolvers<{ stopped: boolean }>();
  const next = Promise.withResolvers<{ stopped: boolean }>();
  mock.test
    .mockReturnValueOnce({ unwrap: () => first.promise })
    .mockReturnValueOnce({ unwrap: () => next.promise });
  await open();
  const white = button('Подсветить');
  const lines = button('Линии');
  await click('Подсветить');
  render({ isBusy: true });
  expect(button(firstCard)?.disabled).toBe(true);
  expect(button('Остановить')).toBe(white);
  await click('Тест RGB');
  await click('Линии');
  expect(mock.stop).toHaveBeenCalledOnce();
  expect(mock.test).toHaveBeenCalledOnce();
  await act(() => {
    first.resolve({ stopped: true });
    return first.promise;
  });
  expect(mock.test).toHaveBeenCalledTimes(2);
  expect(mock.test.mock.calls[1][0]).toMatchObject({ pattern: 'lines', card: '0/0/0' });
  expect(button('Подсветить')).toBe(white);
  expect(button('Остановить')).toBe(lines);
  await click('Остановить');
  expect(mock.stop).toHaveBeenLastCalledWith(
    expect.objectContaining({
      operationId: mock.test.mock.calls[1][0].operationId,
    }),
  );
  await act(() => {
    next.resolve({ stopped: true });
    return next.promise;
  });
  expect(button('Линии')).toBe(lines);
  expect(mock.test).toHaveBeenCalledTimes(2);
});

it('waits for the original test result after Stop and surfaces failed restoration', async () => {
  const pending = Promise.withResolvers<never>();
  mock.test.mockReturnValue({ unwrap: () => pending.promise });
  await open();
  await click('Тест RGB');
  render({ isBusy: true });
  await click('Остановить');
  expect(mock.stop).toHaveBeenCalledWith({
    path: device.path,
    connectionId: device.configurationId,
    operationId: mock.test.mock.calls[0][0].operationId,
  });
  expect(button('Остановить')?.disabled).toBe(true);
  expect(button('Остановить')?.parentElement?.querySelector('[role="progressbar"]')).toBeTruthy();
  await act(() => {
    pending.reject({ data: { message: 'Возврат не подтверждён' } });
    return Promise.resolve();
  });
  expect(container.textContent).toContain('Возврат не подтверждён');
  expect(container.textContent).not.toContain('режим восстановлен');
});

it('aborts on tab exit and discards the old selection', async () => {
  const abort = vi.fn();
  mock.test.mockReturnValue({ unwrap: () => new Promise(() => {}), abort });
  await open();
  await click('Линии');
  await click('Свойства');
  expect(abort).toHaveBeenCalledOnce();
  await click('Диагностика');
  expect(button('Линии')?.disabled).toBe(true);
});

it('handles a missing endpoint without enabling tests', async () => {
  const missing = Object.assign(new Error('Not found'), { status: 404 });
  mock.scan.mockReturnValue({ unwrap: () => Promise.reject(missing) });
  await open();
  expect(container.textContent).toContain('недоступна');
  expect(button('Подсветить')?.disabled).toBe(true);
});

it('confirms a new Ethernet measurement for the selected address before refreshing', async () => {
  mock.reset.mockReturnValue({ unwrap: () => Promise.resolve({ started: 1 }) });
  await open();
  await click('Новый замер Ethernet');
  expect(mock.reset).not.toHaveBeenCalled();
  await click('Обнулить и начать');
  expect(mock.reset).toHaveBeenCalledWith(
    expect.objectContaining({ targets: [target], expectedRevision: 'layout', confirmReset: true }),
  );
  expect(mock.scan).toHaveBeenCalledTimes(2);
});

it('keeps waiting, active and completed cells in position and ignores late replies after stop', async () => {
  const gate = Promise.withResolvers<typeof report>();
  const abort = vi.fn();
  mock.scan.mockReturnValue({ unwrap: () => gate.promise, abort });
  render();
  await click('Диагностика');
  await click('Запустить опрос модулей');
  mock.scanning = true;
  const progress = mock.scan.mock.calls[0][0].onProgress!;
  const layout = report.screens[0].map(({ status, modelId, ...position }) => position);
  act(() => {
    progress({ layout });
    progress({ current: '0/0/0' });
  });
  const first = button('Порт 1 · Карта 1')!;
  expect(first.disabled).toBe(true);
  expect(first.getAttribute('aria-busy')).toBe('true');
  expect(first.textContent).toContain('Опрос…');
  expect(container.textContent).toContain('Ожидание');
  expect(container.textContent).not.toContain('Нет ответа');
  expect(container.textContent).toContain('0 из 2');
  act(() => {
    progress({
      key: '0/0/0',
      fields: { modelId: 0x4508, status: report.screens[0][0].status } as Partial<CabinetInfo>,
      ethernet: { target, status: 'ok' },
    });
    progress({ current: '0/0/1' });
  });
  expect(button('Порт 1 · Карта 1')).toBe(first);
  expect(first.textContent).toContain('27 °C');
  expect(first.textContent).toContain('A5S');
  expect(container.textContent).toContain('1 из 2');
  expect(button('Тест RGB')?.disabled).toBe(true);
  mock.scanning = false;
  await click('Отменить опрос');
  expect(abort).toHaveBeenCalledOnce();
  await act(async () => {
    progress({
      key: '0/0/1',
      fields: { modelId: 0x4106 },
      ethernet: { target: absent, status: 'ok' },
    });
    gate.resolve(report);
    await gate.promise;
  });
  expect(container.textContent).toContain('Опрос прерван');
  expect(container.textContent).toContain('Не опрошена');
  expect(container.textContent).not.toContain('2 из 2');
  expect(first.disabled).toBe(true);
});

it('fills remote cabinets by physical address and ignores layouts from old hosts', async () => {
  mock.remote = true;
  mock.version = '5.9.0';
  const layout = report.screens[0].map(({ status, modelId, ...position }) => position);
  mock.snapshot.mockReturnValue({
    isLoading: true,
    preview: { layout, current: '0/0/0' },
    telemetry: [{ ...report.screens[0][0], card: 1 }],
  });
  render({ screenCheckAvailable: false });
  await click('Диагностика');
  const cell = (card: number) => container.querySelector(`[aria-label="Порт 1 · Карта ${card}"]`);
  expect(cell(1)?.textContent).toContain('Опрос…');
  expect(cell(2)?.textContent).toContain('27 °C');
  expect(container.textContent).toContain('1 из 2');
  mock.version = '5.8.5';
  render({ screenCheckAvailable: false });
  expect(cell(1)).toBeNull();
  expect(cell(2)?.textContent).toContain('27 °C');
});

it('shows Taurus monitor readings while its first model is still pending', async () => {
  const layout = report.screens[0].map((c, i) => ({
    ...c,
    modelId: undefined,
    working: !i,
    temperature: i ? null : 31,
  }));
  mock.snapshot.mockReturnValue({
    isLoading: true,
    preview: { layout, current: '0/0/0' },
    telemetry: [],
  });
  render({ taurus: { authenticated: true } as Novastar['taurus'] });
  await click('Диагностика');
  expect(container.textContent).toContain('31 °C');
  expect(container.textContent).toContain('Нет ответа');
  expect(
    container.querySelector('[aria-label="Порт 1 · Карта 1"]')?.getAttribute('aria-busy'),
  ).toBe('true');
});
