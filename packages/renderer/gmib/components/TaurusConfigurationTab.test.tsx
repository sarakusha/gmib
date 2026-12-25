import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Novastar } from '/@common/novastar';

import TaurusConfigurationTab from './TaurusConfigurationTab';

const api = vi.hoisted(() => ({
  current: vi.fn(),
  inspect: vi.fn(),
  apply: vi.fn(),
}));

vi.mock('./TaurusNcpConfiguration', () => ({ default: () => null }));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: vi.fn() }) }));
vi.mock('../api/novastar', async () => {
  const { useState } = await import('react');
  const mutation = (request: (arg: unknown) => unknown) =>
    function useMutation() {
      const [data, setData] = useState<unknown>();
      const trigger = (arg: unknown) => {
        const result = request(arg);
        setData(result);
        return { unwrap: () => Promise.resolve(result) };
      };
      return [trigger, { data, reset: () => setData(undefined), isLoading: false }];
    };
  return {
    useGetTaurusScreenConfigurationQuery: api.current,
    useInspectTaurusScreenConfigurationMutation: mutation(api.inspect),
    useApplyTaurusScreenConfigurationMutation: mutation(api.apply),
    useRestoreTaurusScreenConfigurationMutation: mutation(vi.fn()),
  };
});

const path = 'taurus:123';
const card = (port: number, connection: number) => ({
  port,
  connection,
  x: connection * 120,
  y: port * 60,
  width: 120,
  height: 60,
});
const topology = (receivingCards: ReturnType<typeof card>[]) => ({
  screens: [{ id: 0, offset: { x: 0, y: 0 }, size: { width: 960, height: 120 }, receivingCards }],
});
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
const render = (cards = [card(0, 0)], devicePath = path) => {
  api.current.mockReturnValue({ data: { current: topology(cards) }, isFetching: false });
  const device = { path: devicePath, taurus: { authenticated: true } } as Novastar;
  act(() => root.render(<TaurusConfigurationTab selected device={device} />));
};
const byLabel = (label: string) =>
  container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
const button = (text: string) =>
  [...container.querySelectorAll('button')].find(
    item => item.textContent?.trim() === text || item.getAttribute('aria-label') === text,
  );
const click = async (item?: HTMLElement | null) => {
  if (!item) throw new Error('Missing control');
  await act(() => {
    item.click();
    return Promise.resolve();
  });
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('dialogs', { showOpenDialogSync: () => ['test.scr'] });
  vi.stubGlobal(
    'confirm',
    vi.fn(() => false),
  );
  api.inspect.mockReturnValue({
    target: topology([card(1, 0)]),
    scrVersion: 2,
    warnings: ['Изменился порт'],
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('shows the current layout on demand and compares it with SCR before a confirmed write', async () => {
  render();
  expect(byLabel('Текущая схема')).toBeNull();
  await click(button('Схема'));
  expect(byLabel('Текущая схема')).toBeTruthy();
  expect(api.inspect).not.toHaveBeenCalled();
  await click(byLabel('Выбрать SCR'));
  expect(byLabel('Текущая схема')).toBeNull();
  expect(byLabel('На контроллере')).toBeTruthy();
  expect(byLabel('Из SCR')).toBeTruthy();
  expect(container.textContent).toContain('Изменился порт');
  expect(button('Применить SCR')?.disabled).toBe(false);
  await click(button('Применить SCR'));
  expect(window.confirm).toHaveBeenCalledOnce();
  expect(container.querySelector('input[type="checkbox"]')).toBeNull();
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('960×120'));
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Изменился порт'));
  expect(api.apply).not.toHaveBeenCalled();
  await click(byLabel('Выбрать SCR'));
  expect(button('Применить SCR')?.disabled).toBe(false);
  vi.mocked(window.confirm).mockReturnValue(true);
  await click(button('Применить SCR'));
  expect(window.confirm).toHaveBeenCalledTimes(2);
  expect(api.apply).toHaveBeenCalledWith({ path, filename: 'test.scr' });
  expect(button('Применить SCR')).toBeUndefined();
});

it('keeps the final SCR confirmation when the topology has no warnings', async () => {
  api.inspect.mockReturnValue({ target: topology([card(0, 0)]), warnings: [] });
  render();
  await click(byLabel('Выбрать SCR'));
  await click(button('Применить SCR'));
  expect(window.confirm).toHaveBeenCalledOnce();
  expect(api.apply).not.toHaveBeenCalled();
});

it('clears layout and SCR when switching players without offering the legacy flash command', async () => {
  render();
  await click(button('Схема'));
  await click(byLabel('Выбрать SCR'));
  expect(container.textContent).not.toContain('Коррекция с плат');
  render(undefined, 'taurus:456');
  expect(byLabel('Текущая схема')).toBeNull();
  expect(byLabel('Из SCR')).toBeNull();
  expect(button('Применить SCR')).toBeUndefined();
  expect(button('Загрузить с плат и сохранить')).toBeUndefined();
  expect(api.apply).not.toHaveBeenCalled();
});
