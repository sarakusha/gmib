import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Novastar } from '/@common/novastar';

import TaurusConfigurationTab from './TaurusConfigurationTab';

const api = vi.hoisted(() => ({
  current: vi.fn(),
  inspect: vi.fn(),
  apply: vi.fn(),
  check: vi.fn(),
  save: vi.fn(),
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
    useInspectTaurusCalibrationMutation: mutation(api.check),
    useApplyTaurusCalibrationMutation: mutation(api.save),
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
const checkbox = (text: string) =>
  [...container.querySelectorAll('label')]
    .find(item => item.textContent?.includes(text))
    ?.querySelector('input');
const click = async (item?: HTMLElement | null) => {
  if (!item) throw new Error('Missing control');
  await act(() => {
    item.click();
    return Promise.resolve();
  });
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
  expect(button('Применить SCR')?.disabled).toBe(true);
  await click(checkbox('Размеры, карты'));
  await click(button('Применить SCR'));
  expect(window.confirm).toHaveBeenCalledOnce();
  expect(api.apply).not.toHaveBeenCalled();
  await click(byLabel('Выбрать SCR'));
  expect(button('Применить SCR')?.disabled).toBe(true);
  await click(checkbox('Размеры, карты'));
  vi.mocked(window.confirm).mockReturnValue(true);
  await click(button('Применить SCR'));
  expect(api.apply).toHaveBeenCalledWith({ path, filename: 'test.scr' });
  expect(button('Применить SCR')).toBeUndefined();
});

it('clears layout, SCR and calibration selections when switching players', async () => {
  render();
  await click(button('Схема'));
  await click(byLabel('Выбрать SCR'));
  await click(checkbox('Размеры, карты'));
  await click(byLabel('Порт 1, карта 1'));
  render(undefined, 'taurus:456');
  expect(byLabel('Текущая схема')).toBeNull();
  expect(byLabel('Из SCR')).toBeNull();
  expect(button('Применить SCR')).toBeUndefined();
  expect(byLabel('Порт 1, карта 1')?.checked).toBe(false);
  expect(api.apply).not.toHaveBeenCalled();
});

it('sorts calibration cards by port and address and checks each address only once', async () => {
  const row = Array.from({ length: 8 }, (_, i) => card(0, i));
  render([card(1, 0), ...row.reverse(), card(0, 3)]);
  const groups = [...container.querySelectorAll('[role="group"]')];
  expect(groups.map(group => group.getAttribute('aria-label'))).toEqual(['Порт 1', 'Порт 2']);
  expect(
    [...groups[0].querySelectorAll('input')].map(input => input.getAttribute('aria-label')),
  ).toEqual(Array.from({ length: 8 }, (_, i) => `Порт 1, карта ${i + 1}`));
  expect(groups[1].textContent).toContain('Карта 1');
  await click(checkbox('Все карты'));
  await click(button('Проверить платы'));
  const { targets } = api.check.mock.calls[0][0];
  expect(targets).toHaveLength(9);
  expect(targets).toEqual(
    expect.arrayContaining(
      [...row, card(1, 0)].map(({ port, connection }) => ({ port, receivingCard: connection })),
    ),
  );
  render();
  expect(checkbox('Все карты')).toBeUndefined();
  expect(button('Проверить платы')?.disabled).toBe(true);
});

it('requires partial coverage approval and confirmation before saving calibration', async () => {
  const target = { port: 0, receivingCard: 0 };
  api.check.mockReturnValue({
    cards: [
      {
        ...target,
        modules: [
          { index: 0, present: true, ...card(0, 0) },
          { index: 1, present: false },
        ],
      },
    ],
  });
  api.save.mockReturnValue({ cards: [], completed: 1, total: 1 });
  render();
  expect(checkbox('Все карты')).toBeUndefined();
  await click(byLabel('Порт 1, карта 1'));
  await click(button('Проверить платы'));
  expect(api.check).toHaveBeenCalledWith({ path, targets: [target] });
  expect(container.querySelector('summary')?.textContent).toContain('найдено плат 1 из 2');
  const save = 'Загрузить с плат и сохранить';
  expect(button(save)?.disabled).toBe(true);
  await click(checkbox('Загрузить с неполного'));
  await click(button(save));
  expect(window.confirm).toHaveBeenCalledOnce();
  expect(api.save).not.toHaveBeenCalled();
  await click(byLabel('Порт 1, карта 1'));
  expect(button(save)).toBeUndefined();
  await click(byLabel('Порт 1, карта 1'));
  await click(button('Проверить платы'));
  expect(button(save)?.disabled).toBe(true);
  await click(checkbox('Загрузить с неполного'));
  vi.mocked(window.confirm).mockReturnValue(true);
  await click(button(save));
  expect(api.save).toHaveBeenCalledWith({ path, targets: [target], allowPartial: true });
});

it('prevents a partial save when a selected card has no readable module', async () => {
  api.check.mockReturnValue({
    cards: [true, false].map((present, receivingCard) => ({
      port: 0,
      receivingCard,
      modules: [{ index: 0, present, ...card(0, 0) }],
    })),
  });
  render([card(0, 0), card(0, 1)]);
  await click(checkbox('Все карты'));
  await click(button('Проверить платы'));
  expect(container.textContent).toContain('Не у всех выбранных карт');
  expect(checkbox('Загрузить с неполного')).toBeUndefined();
  expect(button('Загрузить с плат и сохранить')).toBeUndefined();
  expect(api.save).not.toHaveBeenCalled();
});
