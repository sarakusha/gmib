import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { type CabinetInfo, NovastarSelector } from '/@common/helpers';

import NovastarCardTelemetry from './NovastarCardTelemetry';

const card = {
  screen: 0,
  port: 0,
  card: 0,
  sender: 0,
  column: 0,
  row: 1,
  left: 0,
  top: 192,
  working: true,
  temperature: 35,
  voltage: 3.4,
  fpgaVersion: 'V1',
};
const selectors = new Set([NovastarSelector.Temperature, NovastarSelector.Voltage]);
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it('shows one-based addresses, readings and availability from the last Taurus poll', () => {
  const offline = {
    ...card,
    port: 1,
    card: 2,
    row: 0,
    working: false,
    temperature: null,
    voltage: null,
  };
  act(() =>
    root.render(
      <NovastarCardTelemetry
        taurus
        screens={[['0', [offline, card]]]}
        ready
        selectors={selectors}
      />,
    ),
  );
  const active = container.querySelector('[aria-label="Порт 1 · Карта 1"]');
  expect(container.textContent).toContain('На связи 1 из 2');
  expect(active?.textContent).toContain('35 °C');
  expect(active?.textContent).toContain('3,4 В');
  expect(active?.textContent).not.toContain('V1');
  expect(container.querySelector('[aria-label="Порт 2 · Карта 3"]')?.textContent).toContain(
    'Нет ответа',
  );
});

it('does not count missing status as a failed probe on older hosts', () => {
  const legacy = { ...card, working: undefined };
  act(() =>
    root.render(
      <NovastarCardTelemetry
        taurus
        screens={[['0', [legacy, { ...legacy, card: 1 }]]]}
        ready
        selectors={new Set([NovastarSelector.FPGA_Version])}
      />,
    ),
  );
  expect(container.textContent).not.toMatch(/На связи|Нет ответа|°C/);
  expect(container.querySelectorAll('[role=group]')).toHaveLength(2);
  expect(container.textContent).toContain('FPGA V1');
});

it('distinguishes login, initial, pending and failed states', () => {
  const render = (ready: boolean, loading = false, failed = false) =>
    act(() =>
      root.render(
        <NovastarCardTelemetry
          taurus
          screens={[]}
          selectors={selectors}
          ready={ready}
          loading={loading}
          failed={failed}
        />,
      ),
    );
  render(false);
  expect(container.textContent).toContain('Войдите');
  render(true);
  expect(container.textContent).toContain('Для опроса');
  render(true, true);
  expect(container.querySelector('[role=progressbar]')).not.toBeNull();
  render(true, false, true);
  expect(container.textContent).toContain('Не удалось');
});

it('renders Classic status, version-only responses and timeouts with port addresses', () => {
  const status = {
    tempInfoInScanCard: { IsValid: 1, Value: 27 },
    voltageInfoInScanCard: { IsValid: 0, Value: 50 },
  } as CabinetInfo['status'];
  const classic = {
    ...card,
    working: undefined,
    temperature: undefined,
    voltage: undefined,
    fpgaVersion: undefined,
  };
  act(() =>
    root.render(
      <NovastarCardTelemetry
        taurus={false}
        ready
        screens={[
          [
            '0',
            [
              { ...classic, status },
              { ...classic, port: 1, fpgaVersion: 'V1' },
              { ...classic, port: 1, card: 1 },
            ],
          ],
        ]}
        selectors={new Set([...selectors, NovastarSelector.FPGA_Version])}
      />,
    ),
  );
  expect(container.textContent).toContain('На связи 2 из 3');
  expect(container.textContent).toContain('27 °C');
  expect(container.textContent).not.toContain('50 В');
  expect(container.textContent).toContain('FPGA V1');
  expect(container.querySelector('[aria-label="Порт 2 · Карта 2"]')?.textContent).toContain(
    'Нет ответа',
  );
});
