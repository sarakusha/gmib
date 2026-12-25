import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import TaurusNcpConfiguration from './TaurusNcpConfiguration';

const api = vi.hoisted(() => ({
  inspect: vi.fn(),
  apply: vi.fn(),
  firmware: vi.fn(),
  save: vi.fn(),
}));

vi.mock('../api/novastar', () => ({
  useInspectTaurusNcpConfigurationMutation: () => [api.inspect, {}],
  useApplyTaurusNcpConfigurationMutation: () => [api.apply, {}],
  useApplyTaurusFirmwareMutation: () => [api.firmware, {}],
  useSaveTaurusNcpConfigurationMutation: () => [api.save, {}],
}));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: vi.fn() }) }));

const target = {
  port: 0,
  receivingCard: 0,
  version: { modelId: 7 },
  x: 0,
  y: 0,
  width: 120,
  height: 100,
};
const missing = { ...target, receivingCard: 1, version: { modelId: 7, error: 'offline' } };
const cabinet = {
  index: 0,
  name: 'Test',
  firmware: { filename: 'test.bin', modelId: 7, files: [] },
};
const preview = { cabinets: [cabinet], targets: [target, missing] };
const reply = (value: unknown) => ({ unwrap: () => Promise.resolve(value) });
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
let path = '';
const byLabel = (label: string) =>
  container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
const button = (text: string) =>
  [...container.querySelectorAll('button')].find(item => item.textContent?.trim() === text);
const click = async (item?: HTMLElement | null) => {
  if (!item) throw new Error('Missing control');
  await act(() => {
    item.click();
    return Promise.resolve();
  });
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('dialogs', {
    showOpenDialogSync: () => ['test.ncp'],
    showSaveDialogSync: () => 'copy.ncp',
  });
  vi.stubGlobal(
    'confirm',
    vi.fn(() => true),
  );
  api.inspect.mockReturnValue(reply(preview));
  api.apply.mockReturnValue(reply({ completed: 1, total: 1 }));
  api.firmware.mockReturnValue(reply({ completed: 1, total: 1 }));
  api.save.mockReturnValue(reply({ filename: 'copy.ncp' }));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  path = 'taurus:' + expect.getState().currentTestName;
  act(() => root.render(<TaurusNcpConfiguration path={path} />));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('keeps firmware separate and excludes unavailable cards from NCP writes', async () => {
  await click(byLabel('Выбрать NCP'));
  expect(container.querySelector('summary')?.textContent).toContain('Прошивка карт');
  expect(container.querySelector('details')?.open).toBe(false);
  expect(container.textContent).not.toContain('DATA');
  expect(byLabel('Выбрать все доступные карты')).toBeNull();
  expect(byLabel('Порт 1, карта 2')?.disabled).toBe(true);
  expect(byLabel('Порт 1, карта 1')?.checked).toBe(false);
  expect(button('Применить NCP')?.disabled).toBe(true);
  expect(button('Прошить карты')?.disabled).toBe(true);
  await click(byLabel('Порт 1, карта 1'));
  expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
  expect(button('Применить NCP')?.disabled).toBe(false);
  expect(button('Прошить карты')?.disabled).toBe(false);
  await click(button('Применить NCP'));
  expect(window.confirm).toHaveBeenCalledOnce();
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Порт 1, карта 1 — 0x0007'));
  expect(api.apply).toHaveBeenCalledWith({
    path,
    filename: 'test.ncp',
    cabinetIndex: 0,
    targets: [{ port: 0, receivingCard: 0 }],
  });
  expect(api.firmware).not.toHaveBeenCalled();
});

it('lists all catalog candidates and keeps the decimal ID for a card without a hardware ID', async () => {
  api.inspect.mockReturnValue(
    reply({
      ...preview,
      targets: [{ ...target, version: { modelId: 0x4301 } }, missing],
    }),
  );
  await click(byLabel('Выбрать NCP'));
  expect(container.querySelector('[title="ID модели 17153"]')?.textContent).toBe(
    'MRV330Q-X / MRV332-X / MRV336 (0x4301)',
  );
  expect(container.querySelector('summary')?.textContent).toBe('Прошивка карт · 0x0007');
  expect(container.querySelector('summary')?.title).toBe('ID модели 7');
  expect(container.querySelector('details')?.textContent).not.toContain('ID модели 7');
});

it('selects only available rows and disables firmware when model IDs differ', async () => {
  api.inspect.mockReturnValue(
    reply({
      ...preview,
      targets: [target, missing, { ...target, port: 1, version: { modelId: 8 } }],
    }),
  );
  await click(byLabel('Выбрать NCP'));
  await click(byLabel('Выбрать все доступные карты'));
  expect(byLabel('Порт 1, карта 2')?.checked).toBe(false);
  expect(byLabel('Порт 2, карта 1')?.checked).toBe(true);
  expect(button('Прошить карты')).toBeUndefined();
  await click(byLabel('Порт 2, карта 1'));
  expect(button('Применить NCP')?.disabled).toBe(false);
  expect(button('Прошить карты')?.disabled).toBe(false);
});

it('identifies incompatible cards by port and model and limits the warning to three rows', async () => {
  const targets = Array.from({ length: 7 }, (_, port) => ({
    ...target,
    port,
    version: { modelId: port === 0 ? 0x4508 : 0x4802 },
  }));
  api.inspect.mockReturnValue(
    reply({
      cabinets: [{ ...cabinet, firmware: { ...cabinet.firmware, modelId: 0x4508 } }],
      targets,
    }),
  );
  await click(byLabel('Выбрать NCP'));
  await click(byLabel('Выбрать все доступные карты'));
  const warning = container.querySelector('details [role="alert"]')?.textContent;
  expect(warning).toContain('Прошивка для A5S (0x4508)');
  expect(warning).toContain('Порт 2, карта 1 — A10SPro (0x4802)');
  expect(warning).not.toContain('Порт 1,');
  expect(warning).not.toContain('Порт 5,');
  expect(warning).toContain('и ещё 3');
  expect(button('Прошить карты')).toBeUndefined();
});

it('drops stale selections after firmware updates', async () => {
  const firmware = { ...cabinet.firmware, modelId: 0x4802, model: 'A10s Pro' };
  api.inspect
    .mockReturnValueOnce(
      reply({
        cabinets: [{ ...cabinet, firmware }],
        targets: [{ ...target, version: { modelId: 0x4802 } }, missing],
      }),
    )
    .mockReturnValueOnce(
      reply({
        ...preview,
        targets: [
          { ...missing, receivingCard: 0 },
          { ...target, receivingCard: 1 },
        ],
      }),
    );
  await click(byLabel('Выбрать NCP'));
  await click(byLabel('Порт 1, карта 1'));
  await click(container.querySelector('summary'));
  await click(button('Прошить карты'));
  expect(window.confirm).toHaveBeenCalledOnce();
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('A10s Pro (0x4802)'));
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Если питание прервётся'));
  expect(api.firmware).toHaveBeenCalledWith({
    path,
    filename: 'test.ncp',
    cabinetIndex: 0,
    targets: [{ port: 0, receivingCard: 0 }],
  });
  expect(api.inspect).toHaveBeenCalledTimes(2);
  expect(byLabel('Порт 1, карта 1')?.disabled).toBe(true);
  expect(byLabel('Порт 1, карта 1')?.checked).toBe(false);
  expect(button('Применить NCP')?.disabled).toBe(true);
  await click(byLabel('Порт 1, карта 2'));
  await click(button('Применить NCP'));
  expect(api.apply).toHaveBeenCalledWith(
    expect.objectContaining({ targets: [{ port: 0, receivingCard: 1 }] }),
  );
});

it('keeps DATA edits visible even when the table is collapsed', async () => {
  const blocks = [0, 1].map(index => ({
    index,
    physicalStart: index,
    physicalEnd: index,
    logicalGroups: [index],
  }));
  api.inspect.mockReturnValue(
    reply({ ...preview, cabinets: [{ ...cabinet, dataGroupMapping: { blocks, capacity: 1 } }] }),
  );
  await click(byLabel('Выбрать NCP'));
  const summary = container.querySelector('summary');
  expect(summary?.textContent).toContain('Порядок DATA-групп');
  await click(summary);
  await click(byLabel('Переместить блок 1 вниз'));
  await click(summary);
  expect(container.textContent).toContain('При записи изменится порядок DATA');
  await click(button('Сохранить новый NCP'));
  expect(api.save).toHaveBeenCalledWith({
    sourcePath: 'test.ncp',
    destinationPath: 'copy.ncp',
    cabinetIndex: 0,
    dataGroupOrder: [1, 0],
  });
  expect(api.apply).not.toHaveBeenCalled();
  await click(byLabel('Порт 1, карта 1'));
  vi.mocked(window.confirm).mockReturnValue(false);
  await click(button('Применить NCP'));
  expect(window.confirm).toHaveBeenCalledWith(
    expect.stringContaining('Изменится порядок DATA-групп'),
  );
  expect(api.apply).not.toHaveBeenCalled();
});

it('asks once per operation, preserves selection after cancel and confirms again after returning', async () => {
  api.inspect.mockReturnValue(
    reply({ ...preview, cabinets: [{ ...cabinet, cardModel: 'Custom' }] }),
  );
  await click(byLabel('Выбрать NCP'));
  await click(byLabel('Порт 1, карта 1'));
  await click(container.querySelector('summary'));
  vi.mocked(window.confirm).mockReturnValue(false);
  await click(button('Применить NCP'));
  await click(button('Прошить карты'));
  expect(window.confirm).toHaveBeenCalledTimes(2);
  expect(window.confirm).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining('Модель карты в NCP: Custom'),
  );
  expect(window.confirm).toHaveBeenNthCalledWith(2, expect.stringContaining('Прошить test.bin'));
  expect(api.apply).not.toHaveBeenCalled();
  expect(api.firmware).not.toHaveBeenCalled();

  act(() => root.render(null));
  act(() => root.render(<TaurusNcpConfiguration path={path} />));
  expect(byLabel('Порт 1, карта 1')?.checked).toBe(true);
  await click(button('Применить NCP'));
  await click(button('Прошить карты'));
  expect(window.confirm).toHaveBeenCalledTimes(4);
  expect(api.apply).not.toHaveBeenCalled();
  expect(api.firmware).not.toHaveBeenCalled();
});

it('preserves DATA on the same topology and requires inspection after an SCR change', async () => {
  const blocks = [0, 1].map(index => ({
    index,
    physicalStart: index,
    physicalEnd: index,
    logicalGroups: [index],
  }));
  api.inspect.mockReturnValue(
    reply({ ...preview, cabinets: [{ ...cabinet, dataGroupMapping: { blocks, capacity: 1 } }] }),
  );
  const render = (topologyKey?: string) =>
    act(() => root.render(<TaurusNcpConfiguration path={path} topologyKey={topologyKey} />));
  render('original');
  await click(byLabel('Выбрать NCP'));
  await click(container.querySelector('summary'));
  await click(byLabel('Переместить блок 1 вниз'));
  await click(byLabel('Порт 1, карта 1'));

  act(() => root.render(null));
  render();
  render('original');
  expect(byLabel('Порт 1, карта 1')?.checked).toBe(true);
  expect(button('Сохранить новый NCP')).toBeDefined();
  render('changed');
  expect(container.textContent).toContain('Топология изменилась');
  expect(button('Применить NCP')).toBeUndefined();
  expect(button('Прошить карты')).toBeUndefined();
  expect(api.inspect).toHaveBeenCalledOnce();
  render('original');
  await click(button('Проверить заново'));
  expect(api.inspect).toHaveBeenCalledTimes(2);
  expect(byLabel('Порт 1, карта 1')?.checked).toBe(false);
  expect(button('Применить NCP')?.disabled).toBe(true);
  expect(button('Сохранить новый NCP')).toBeUndefined();
});

it('switches card formats, keeps the NCP on cancel and clears its saved preview', async () => {
  const card = { filename: 'card.OSCFG', content: 'AQ==' };
  const select = vi
    .fn()
    .mockReturnValueOnce({ ncpPath: '/test.ncp' })
    .mockReturnValueOnce(undefined)
    .mockReturnValueOnce(card);
  vi.stubGlobal('dialogs', { selectTaurusCardFile: select });
  const onCardFile = vi.fn();
  const render = (cardFilename?: string) =>
    act(() =>
      root.render(
        <TaurusNcpConfiguration path={path} onCardFile={onCardFile} cardFilename={cardFilename} />,
      ),
    );
  render('');
  const pick = () => click(byLabel('Выбрать RCFGX, NCP или OSCFG'));
  await pick();
  expect(onCardFile).toHaveBeenCalledWith(undefined);
  expect(container.textContent).toContain('test.ncp');
  expect(api.inspect).toHaveBeenCalledWith({ path, filename: '/test.ncp' });
  await click(byLabel('Порт 1, карта 1'));
  await pick();
  expect(onCardFile).toHaveBeenCalledTimes(1);
  expect(button('Применить NCP')?.disabled).toBe(false);
  await pick();
  expect(onCardFile).toHaveBeenLastCalledWith(card);
  expect(api.inspect).toHaveBeenCalledTimes(1);
  act(() => root.render(null));
  render(card.filename);
  expect(container.textContent).toContain(card.filename);
  expect(button('Применить NCP')).toBeUndefined();
});
