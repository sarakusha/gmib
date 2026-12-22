import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Novastar } from '/@common/novastar';
import type { CabinetTestRequest } from '/@common/novastarScreenCheck';
import ToolbarProvider, { useToolbar } from '../providers/ToolbarProvider';
import NovastarTabs from './NovastarTabs';

const mock = vi.hoisted(() => ({
  remote: false,
  tab: 'devices',
  scan: vi.fn(),
  reset: vi.fn(),
  test: vi.fn<(request: CabinetTestRequest) => unknown>(),
  stop: vi.fn(),
}));
vi.mock('../api/classicConfiguration', () => ({
  useStartClassicEthernetMutation: () => [mock.reset, { isLoading: false }],
}));
vi.mock('../api/novastarScreenCheck', () => ({
  useScanScreenMutation: () => [mock.scan, { isLoading: false }],
  useTestCabinetMutation: () => [mock.test],
  useStopCabinetTestMutation: () => [mock.stop],
}));
vi.mock('../store', () => ({ useSelector: (selector: () => unknown) => selector() }));
vi.mock('../store/selectors', () => ({
  selectCurrentTab: () => mock.tab,
  selectSessionVersion: () => '5.8.5',
}));
vi.mock('/@common/remote', () => ({
  get isRemoteSession() {
    return mock.remote;
  },
  version: undefined,
}));
vi.mock('./NovastarDeviceTab', () => ({ default: () => null }));
vi.mock('./NovastarTelemetryTab', () => ({ default: () => null }));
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
  mock.remote = false;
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
  const cards = container.querySelectorAll('button[aria-pressed]');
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
  await click('Подсветить');
  expect(container.textContent).toContain('Подсветка белым');
  expect(mock.test).toHaveBeenCalledWith(
    expect.objectContaining({ card: '0/0/0', scanId: 'scan', pattern: 'identify' }),
  );
  await act(() => {
    pending.resolve({ stopped: false });
    return pending.promise;
  });
  expect(container.textContent).toContain('Исходный режим восстановлен');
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
  expect(container.textContent).toContain('Возвращаем');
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
