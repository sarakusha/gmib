import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import NovastarTabs from './NovastarTabs';

import type { Novastar } from '/@common/novastar';

const mock = vi.hoisted(() => ({
  remote: false,
  version: undefined as string | undefined,
  sessionVersion: undefined as string | undefined,
  tab: 'devices',
  read: vi.fn(),
  query: vi.fn(),
  inspectTopology: vi.fn(),
  applyTopology: vi.fn(),
  exportTopology: vi.fn(),
  exportCards: vi.fn(),
  restore: vi.fn(),
  inspectCard: vi.fn(),
  applyCard: vi.fn(),
  saveCard: vi.fn(),
  calibration: vi.fn(),
  enqueueSnackbar: vi.fn(),
}));

vi.mock('../api/novastar', () => {
  const mutation = () => [vi.fn(), {}];
  return {
    useApplyTaurusFirmwareMutation: mutation,
    useApplyTaurusNcpConfigurationMutation: mutation,
    useInspectTaurusNcpConfigurationMutation: mutation,
    useSaveTaurusNcpConfigurationMutation: mutation,
  };
});

vi.mock('../api/classicConfiguration', () => ({
  readClassicConfigurationFile: mock.read,
  useGetClassicConfigurationQuery: mock.query,
  useInspectClassicTopologyMutation: () => [mock.inspectTopology],
  useExportClassicTopologyMutation: () => [mock.exportTopology],
  useExportClassicCardsMutation: () => [mock.exportCards],
  useApplyClassicTopologyMutation: () => [mock.applyTopology],
  useRestoreClassicTopologyMutation: () => [mock.restore],
  useInspectClassicCardMutation: () => [mock.inspectCard],
  useApplyClassicCardMutation: () => [mock.applyCard],
  useSaveClassicCardMutation: () => [mock.saveCard],
  useRunCardCalibrationMutation: () => [mock.calibration],
}));

vi.mock('../store', () => ({ useSelector: (selector: () => unknown) => selector() }));
vi.mock('../store/selectors', () => ({
  selectCurrentTab: () => mock.tab,
  selectSessionVersion: () => mock.sessionVersion,
}));
vi.mock('/@common/remote', () => ({
  get isRemoteSession() {
    return mock.remote;
  },
  get version() {
    return mock.version;
  },
}));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: mock.enqueueSnackbar }) }));
vi.mock('./TaurusConfigurationTab', () => ({
  default: ({ selected }: { selected: boolean }) => selected && <p>Taurus configuration</p>,
}));
vi.mock('./NovastarScreenCheckTab', () => ({ default: () => null }));
vi.mock('./NovastarDeviceTab', () => ({ default: () => null }));
vi.mock('./NovastarTelemetryTab', () => ({ default: () => null }));

const device: Novastar = {
  path: 'classic',
  connected: true,
  isBusy: false,
  configurationId: 'connection',
};
const address = { path: device.path, connectionId: device.configurationId };
const target = { sender: 0, port: 1, receivingCard: 2 };
const state = {
  current: { screens: [{ width: 320, height: 128, cards: 1, ports: [1] }], targets: [target] },
  revision: 'a'.repeat(64),
  backupAvailable: true,
};
const incoming = {
  screens: [{ width: 640, height: 128, cards: 1, ports: [1] }],
  targets: [target],
};
const unwrap = <T,>(value: T) => ({ unwrap: () => Promise.resolve(value) });

describe('NovaStar Classic configuration', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  const render = (novastar = device) => act(() => root.render(<NovastarTabs device={novastar} />));
  const buttons = (description: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('button')).filter(
      button =>
        button.textContent?.trim() === description ||
        button.getAttribute('aria-label') === description,
    );
  const button = (description: string) => {
    const [match] = buttons(description);
    if (!match) throw new Error(`Missing button: ${description}`);
    return match;
  };
  const click = async (description: string) => {
    await act(() => {
      button(description).click();
      return Promise.resolve();
    });
  };
  const cardSection = () => container.querySelector('input[accept*=".rcfgx"]')!.closest('section')!;
  const choose = async (accept: string, name: string) => {
    const input = container.querySelector<HTMLInputElement>(`input[accept^="${accept}"]`);
    if (!input) throw new Error(`Missing file input: ${accept}`);
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [new File(['test'], name)],
    });
    await act(() => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return Promise.resolve();
    });
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mock.tab = 'devices';
    mock.remote = false;
    mock.version = undefined;
    mock.sessionVersion = undefined;
    mock.read.mockImplementation((file: File) =>
      Promise.resolve({ filename: file.name, content: 'dGVzdA==' }),
    );
    mock.query.mockReturnValue({ currentData: state });
    mock.inspectTopology.mockReturnValue(
      unwrap({ target: incoming, warnings: ['Проверьте порты'], sourceRevision: state.revision }),
    );
    mock.applyTopology.mockReturnValue(unwrap({ current: incoming, backupAvailable: true }));
    mock.restore.mockReturnValue(unwrap(state));
    mock.inspectCard.mockReturnValue(
      unwrap({ format: 'rcfgx', cabinets: [{ index: 3, name: 'Кабинет', parameterCount: 2 }] }),
    );
    mock.applyCard.mockReturnValue(unwrap({ message: 'Параметры применены' }));
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('hides configuration on older hosts when the window URL omits the version', () => {
    mock.remote = true;
    mock.sessionVersion = '5.7.8';
    render();
    expect(buttons('Конфигурация')).toHaveLength(0);
    expect(mock.query).not.toHaveBeenCalled();
  });

  it('only reads while a supported Classic configuration tab is visible', async () => {
    mock.remote = true;
    mock.version = '5.7.9';
    render();
    expect(buttons('Конфигурация')).toHaveLength(0);
    expect(mock.query).not.toHaveBeenCalled();

    mock.version = '5.8.0';
    render();
    expect(buttons('Конфигурация')).toHaveLength(1);
    expect(mock.query.mock.calls.at(-1)?.[1]).toMatchObject({ skip: true });
    await click('Конфигурация');
    expect(mock.query.mock.calls.at(-1)).toMatchObject([address, { skip: false }]);

    mock.tab = 'help';
    mock.query.mockClear();
    render();
    expect(mock.query.mock.calls.at(-1)?.[1]).toMatchObject({ skip: true });
    mock.tab = 'devices';
    mock.query.mockClear();
    await act(() => {
      mock.version = '5.7.9';
      root.render(<NovastarTabs device={device} />);
      return Promise.resolve();
    });
    expect(button('Свойства').getAttribute('aria-selected')).toBe('true');
    expect(mock.query).not.toHaveBeenCalled();
  });

  it('opens on newer remote hosts, and once opened reports a missing endpoint', async () => {
    mock.remote = true;
    mock.version = '5.8.1';
    mock.query.mockReturnValue({
      error: { status: 'PARSING_ERROR', originalStatus: 404, data: '<!DOCTYPE html>' },
    });
    render();
    await click('Конфигурация');
    expect(container.textContent).toContain('Конфигурация недоступна на этом узле GMIB.');
    expect(buttons('Применить SCR')).toHaveLength(0);
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });

  it('suppresses the 5.8.0 RGB notice but shows the virtual SCR rejection until a compatible file is selected', async () => {
    mock.remote = true;
    mock.version = '5.8.0';
    const notice = 'Доступна обычная RGB-схема MCTRL300. Расширенный виртуальный режим недоступен.';
    const reason = 'Без полного чтения доступны только обычные RGB-схемы без виртуального режима';
    mock.query.mockReturnValue({ currentData: { ...state, warning: notice } });
    mock.inspectTopology
      .mockReturnValueOnce(
        unwrap({ target: incoming, warnings: [notice, reason], canApply: false }),
      )
      .mockReturnValueOnce(unwrap({ target: incoming, warnings: [notice] }));
    render();
    await click('Конфигурация');
    expect(container.textContent).not.toContain(notice);
    expect(buttons('Повторить')).toHaveLength(0);
    await choose('.scr', 'virtual.scr');
    expect(container.textContent).not.toContain(notice);
    expect(container.textContent).toContain(reason);
    expect(buttons('Применить SCR')).toHaveLength(0);
    await choose('.scr', 'rgb.scr');
    expect(container.textContent).not.toContain(notice);
    expect(container.textContent).not.toContain(reason);
    expect(buttons('Применить SCR')).toHaveLength(0);
    expect(buttons('Восстановить исходную схему')).toHaveLength(0);
    expect(container.textContent).toContain('Для записи и восстановления схемы обновите');
  });

  it('groups the file actions by section and labels both layouts when comparing SCR', async () => {
    render();
    await click('Конфигурация');
    const [topology, cards] = container.querySelectorAll('section');
    expect(topology.querySelector('h2')?.textContent).toBe('Топология');
    expect(cards.querySelector('h2')?.textContent).toBe('Приёмные карты');
    expect(topology.contains(button('Сохранить текущую в SCR'))).toBe(true);
    expect(cards.contains(button('Сохранить все карты в OSCFG'))).toBe(true);
    expect(topology.querySelector('input[accept=".scr"]')).not.toBeNull();
    expect(cards.querySelector('input[accept*=".rcfgx"]')).not.toBeNull();
    expect(topology.querySelector('h3')).toBeNull();
    expect(topology.querySelector('table[aria-label="Текущая топология"]')).not.toBeNull();

    await choose('.scr', 'display.scr');
    expect(Array.from(topology.querySelectorAll('h3'), heading => heading.textContent)).toEqual([
      'Текущая',
      'Из SCR',
    ]);
  });

  it('previews SCR and card files when only saved topology is available', async () => {
    mock.query.mockReturnValue({
      currentData: { ...state, warning: 'Доступна сохранённая схема', canWriteTopology: false },
    });
    mock.inspectTopology.mockReturnValue(
      unwrap({
        target: incoming,
        warnings: ['Доступна сохранённая схема', 'Проверьте порты'],
        canApply: false,
      }),
    );
    render();
    await click('Конфигурация');
    expect(container.textContent).toContain('Доступна сохранённая схема');
    expect(container.querySelector('h3')?.textContent).toBe('Сохранённая топология');
    await choose('.scr', 'display.scr');
    expect(container.querySelector('table[aria-label="Топология из SCR"]')).not.toBeNull();
    expect(container.textContent?.match(/Доступна сохранённая схема/g)).toHaveLength(1);
    expect(container.textContent).toContain('Проверьте порты');
    expect(button('Применить SCR').disabled).toBe(true);
    expect(button('Восстановить исходную схему').disabled).toBe(true);
    await choose('.rcfgx,.ncp', 'panel.rcfgx');
    const card = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(() => {
      card?.click();
      return Promise.resolve();
    });
    expect(button('Применить к картам').disabled).toBe(false);
  });

  it('allows file inspection and manual retry after a read error but blocks writes', async () => {
    const refetch = vi.fn();
    mock.query.mockReturnValue({
      error: { status: 502, data: { message: 'Не удалось прочитать топологию' } },
      refetch,
    });
    mock.inspectCard.mockReturnValue(
      unwrap({ format: 'ncp', cabinets: [{ index: 0, name: 'Профиль NCP', parameterCount: 1 }] }),
    );
    render();
    await click('Конфигурация');
    await click('Повторить');
    expect(refetch).toHaveBeenCalledOnce();
    await choose('.scr', 'display.scr');
    expect(container.querySelector('table[aria-label="Топология из SCR"]')).not.toBeNull();
    expect(button('Применить SCR').disabled).toBe(true);
    await choose('.rcfgx,.ncp', 'panel.ncp');
    expect(container.textContent).toContain('Профиль NCP');
    expect(button('Применить к картам').disabled).toBe(true);
    expect(buttons('Восстановить исходную схему')).toHaveLength(0);
  });

  it('shows the error message returned by the host', async () => {
    mock.inspectTopology.mockReturnValue({
      unwrap: () =>
        Promise.reject(
          Object.assign(new Error('Conflict'), {
            status: 409,
            data: { message: 'Контроллер занят' },
          }),
        ),
    });
    render();
    await click('Конфигурация');
    await choose('.scr', 'display.scr');
    expect(container.textContent).toContain('Контроллер занят');
    expect(buttons('Применить SCR')).toHaveLength(0);
  });

  it('falls back to the original Taurus controls when the shared endpoint is missing', async () => {
    mock.remote = true;
    mock.version = '5.8.1';
    mock.query.mockReturnValue({ error: { status: 404 } });
    render({
      ...device,
      path: 'taurus:123456',
      configurationId: undefined,
      taurus: { authenticated: true, ethernetConnectionId: 'login' } as Novastar['taurus'],
    });
    await click('Конфигурация');
    expect(mock.query).toHaveBeenCalled();
    expect(container.textContent).toContain('Taurus configuration');
    expect(buttons('Сохранить текущую в SCR')).toHaveLength(0);
  });

  it('keeps Taurus configuration available on an older remote host', async () => {
    mock.remote = true;
    mock.version = '5.7.9';
    render({ ...device, taurus: {} as Novastar['taurus'] });
    await click('Конфигурация');
    expect(container.textContent).toContain('Taurus configuration');
    expect(mock.query).not.toHaveBeenCalled();
  });

  it.each([
    [false, undefined, true],
    [true, '5.8.0', false],
    [true, '5.8.1', true],
    [true, '5.9.0', true],
  ] as const)(
    'uses the shared Taurus controls on remote=%s version=%s',
    async (remote, version, supported) => {
      mock.remote = remote;
      mock.version = version;
      const player = {
        ...device,
        path: 'taurus:123456',
        configurationId: undefined,
        taurus: { authenticated: true, ethernetConnectionId: 'login' } as Novastar['taurus'],
      };
      const screen = {
        ...state.current.screens[0],
        cabinets: [{ ...target, width: 320, height: 128, x: 0, y: 0 }],
      };
      mock.query.mockReturnValue({
        currentData: { ...state, current: { ...state.current, screens: [screen] } },
      });
      const file = { filename: 'sample.rcfgx', content: 'dGVzdA==' };
      vi.stubGlobal('dialogs', { selectTaurusCardFile: () => file });
      render(player);
      await click('Конфигурация');
      if (!supported) {
        expect(mock.query).not.toHaveBeenCalled();
        expect(container.textContent).toContain('Taurus configuration');
        return;
      }
      const session = { path: player.path, connectionId: 'login' };
      expect(mock.query.mock.calls.at(-1)).toMatchObject([session, { skip: false }]);
      expect(button('Сохранить текущую в SCR').disabled).toBe(false);
      expect(button('Сохранить все карты в OSCFG').disabled).toBe(false);
      expect(button('Схема').textContent).toBe('');
      expect(button('Сохранить текущую в SCR').textContent).toBe('');
      expect(button('Сохранить все карты в OSCFG').textContent).toBe('');
      await click('Схема');
      expect(button('Скрыть схему').getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelector('svg[role="img"]')).not.toBeNull();
      expect(container.textContent).toContain('Коррекция с плат');
      const picker = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Выбрать RCFGX, NCP или OSCFG"]',
      )!;
      await act(async () => {
        picker.click();
        await Promise.resolve();
      });
      expect(mock.inspectCard).toHaveBeenCalledWith({ ...session, file });
      const check = container.querySelector<HTMLInputElement>(
        'input[aria-label="Порт 2, карта 3"]',
      )!;
      act(() => check.click());
      await click('Применить к картам');
      await click('Подтвердить');
      expect(mock.applyCard).toHaveBeenCalledWith(
        expect.objectContaining({
          ...session,
          file,
          expectedRevision: state.revision,
          targets: [target],
        }),
      );
    },
  );

  it('saves an OSCFG for all cards without requiring an input file on supported hosts', async () => {
    mock.remote = true;
    mock.version = '5.8.0';
    const saveClassicConfiguration = vi.fn().mockReturnValue(true);
    vi.stubGlobal('dialogs', { saveClassicConfiguration });
    mock.exportCards.mockReturnValue(unwrap({ content: 'YWJj' }));
    render();
    await click('Конфигурация');
    expect(buttons('Сохранить все карты в OSCFG')).toHaveLength(0);
    expect(buttons('Проверить платы')).toHaveLength(0);
    expect(container.querySelector('input[accept*=".oscfg"]')).toBeNull();
    mock.version = '5.8.1';
    render();
    await click('Сохранить все карты в OSCFG');
    expect(mock.exportCards).toHaveBeenCalledWith({ ...address, expectedRevision: state.revision });
    expect(saveClassicConfiguration).toHaveBeenCalledWith('YWJj', 'oscfg');
    expect(mock.applyCard).not.toHaveBeenCalled();
  });

  it.each([undefined, '5.8.1', '5.9.0'])(
    'shows omitted tables only for a saved OSCFG (host %s)',
    async version => {
      mock.remote = Boolean(version);
      mock.version = version;
      const saveClassicConfiguration = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
      vi.stubGlobal('dialogs', { saveClassicConfiguration });
      mock.exportCards.mockReturnValue(
        unwrap({ content: 'YWJj', omittedTables: [{ target, tables: ['LowGrayCode', 'NewOE'] }] }),
      );
      render();
      await click('Конфигурация');
      const save = () => click('Сохранить все карты в OSCFG');
      await save();
      expect(container.textContent).not.toContain('LowGrayCode');
      await save();
      expect(container.textContent).toContain('Контроллер 1, порт 2, карта 3 — LowGrayCode, NewOE');
      expect(mock.enqueueSnackbar).not.toHaveBeenCalled();
      const close = container.querySelector<HTMLButtonElement>('button[aria-label="Закрыть"]');
      expect(close).toBeTruthy();
      act(() => close?.click());
      expect(container.textContent).not.toContain('LowGrayCode');
      await save();
      expect(container.textContent).toContain('LowGrayCode');
      mock.exportCards.mockReturnValue(unwrap({ content: 'YWJj' }));
      await save();
      expect(container.textContent).not.toContain('LowGrayCode');
      expect(mock.enqueueSnackbar).toHaveBeenCalledTimes(1);
    },
  );

  it('only offers matching OSCFG addresses and leaves the SCR untouched', async () => {
    const another = { ...target, port: 2 };
    mock.query.mockReturnValue({
      currentData: { ...state, current: { ...state.current, targets: [target, another] } },
    });
    mock.inspectCard.mockReturnValue(
      unwrap({
        format: 'oscfg',
        cabinets: [
          {
            index: 0,
            name: '0_1_2.rcfgx',
            targets: [target, { ...target, port: 3 }],
            parameterCount: 12,
          },
        ],
      }),
    );
    render();
    await click('Конфигурация');
    await choose('.rcfgx,.ncp,.oscfg', 'copy.oscfg');
    expect(container.textContent).toContain('Доступно карт в текущей схеме: 1 из 2');
    expect(cardSection().querySelector('input[aria-label^="Порт 3,"]')).toBeNull();
    expect(button('Применить к картам').disabled).toBe(true);
    const [card, persist] = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(persist.checked).toBe(false);
    act(() => card.click());
    await click('Применить к картам');
    expect(button('Подтвердить').closest('[role="dialog"]')?.textContent).toContain(
      'Схема экрана останется без изменений',
    );
    await click('Подтвердить');
    expect(mock.applyCard).toHaveBeenCalledWith({
      ...address,
      file: { filename: 'copy.oscfg', content: 'dGVzdA==' },
      cabinetIndex: 0,
      targets: [target],
      persist: false,
    });
    expect(mock.restore).not.toHaveBeenCalled();
    expect(mock.applyTopology).not.toHaveBeenCalled();
  });

  it('saves the inspected current revision locally and previews the original before restore', async () => {
    const saveClassicConfiguration = vi.fn().mockReturnValue(true);
    vi.stubGlobal('dialogs', { saveClassicConfiguration });
    mock.exportTopology.mockReturnValue(unwrap({ content: 'YWJj' }));
    mock.query.mockReturnValue({
      currentData: { ...state, backup: { layout: incoming, createdAt: Date.UTC(2026, 1, 1) } },
    });
    render();
    await click('Конфигурация');
    await click('Сохранить текущую в SCR');
    expect(mock.exportTopology).toHaveBeenCalledWith({
      ...address,
      expectedRevision: state.revision,
    });
    expect(saveClassicConfiguration).toHaveBeenCalledWith('YWJj', 'scr');
    await click('Восстановить исходную схему');
    const dialog = button('Подтвердить').closest('[role="dialog"]');
    expect(dialog?.textContent).toContain('Исходная схема от');
    expect(dialog?.textContent).toContain('2026');
    expect(dialog?.textContent).toContain('640×128');
    await click('Отмена');
    expect(mock.restore).not.toHaveBeenCalled();
  });

  it('previews SCR and confirms both writing and restoring', async () => {
    render();
    await click('Конфигурация');
    await choose('.scr', 'display.scr');
    expect(container.textContent).toContain('320×128');
    expect(container.textContent).toContain('640×128');
    expect(container.textContent).toContain('Проверьте порты');
    expect(mock.applyTopology).not.toHaveBeenCalled();
    await click('Применить SCR');
    await click('Подтвердить');
    expect(mock.applyTopology).toHaveBeenCalledWith({
      ...address,
      file: { filename: 'display.scr', content: 'dGVzdA==' },
      expectedRevision: state.revision,
    });
    await click('Восстановить исходную схему');
    await click('Подтвердить');
    expect(mock.restore).toHaveBeenCalledWith({ ...address, expectedRevision: state.revision });
  });

  it('hides routine SCR notices from older hosts without suppressing compatibility failures', async () => {
    mock.remote = true;
    mock.version = '5.8.0';
    const reason = 'В SCR указан порт 3 контроллера 1. Доступно портов: 2.';
    mock.inspectTopology.mockReturnValue(
      unwrap({
        target: incoming,
        canApply: false,
        warnings: [
          'Сохранённая топология экрана будет заменена.',
          'Меняются адреса карт. При загрузке и восстановлении в картах за пределами выбранной схемы могут остаться прежние параметры.',
          reason,
        ],
      }),
    );
    render();
    await click('Конфигурация');
    await choose('.scr', 'display.scr');
    expect(container.textContent).not.toContain('будет заменена');
    expect(container.textContent).not.toContain('Меняются адреса карт');
    expect(container.textContent).toContain(reason);
  });

  const extra = { ...target, receivingCard: target.receivingCard + 1 };
  const excludedNotice = 'Карты, не вошедшие в схему, могут сохранить прежние настройки.';
  it.each([
    ['resize', [target], [target], false],
    ['add', [target], [target, extra], false],
    ['reorder', [target, extra], [extra, target], false],
    ['remove', [target, extra], [target], true],
    ['change port', [target], [{ ...target, port: 0 }], true],
  ] as const)(
    'explains excluded addresses only at SCR confirmation (%s)',
    async (_, before, after, excluded) => {
      mock.query.mockReturnValue({
        currentData: { ...state, current: { ...state.current, targets: before } },
      });
      mock.inspectTopology.mockReturnValue(
        unwrap({
          target: { ...incoming, targets: after },
          warnings: [],
          sourceRevision: state.revision,
        }),
      );
      render();
      await click('Конфигурация');
      await choose('.scr', 'display.scr');
      expect(document.body.textContent).not.toContain(excludedNotice);
      await click('Применить SCR');
      const dialog = button('Подтвердить').closest('[role="dialog"]');
      expect(dialog?.textContent?.includes(excludedNotice)).toBe(excluded);
      expect(dialog?.querySelector('[role="alert"]')).toBeNull();
      await click('Отмена');
      expect(mock.applyTopology).not.toHaveBeenCalled();
    },
  );

  it('compares the backup, not the selected SCR, when confirming a restore', async () => {
    mock.query.mockReturnValue({
      currentData: { ...state, backup: { layout: { ...incoming, targets: [extra] } } },
    });
    render();
    await click('Конфигурация');
    await choose('.scr', 'display.scr');
    await click('Восстановить исходную схему');
    expect(button('Подтвердить').closest('[role="dialog"]')?.textContent).toContain(excludedNotice);
    expect(mock.restore).not.toHaveBeenCalled();
  });

  it('requires a fresh preview and a second confirmation after a conflict on the master', async () => {
    mock.applyTopology.mockReturnValueOnce({
      unwrap: () =>
        Promise.reject(
          Object.assign(new Error('Conflict'), { status: 409, data: { code: 'stale_topology' } }),
        ),
    });
    render();
    await click('Конфигурация');
    await choose('.scr', 'display.scr');
    await click('Применить SCR');
    await click('Подтвердить');
    expect(button('Применить SCR').disabled).toBe(true);
    expect(container.textContent).toContain('Повторите проверку SCR');
    const updated = 'b'.repeat(64);
    mock.query.mockReturnValue({ currentData: { ...state, revision: updated } });
    mock.inspectTopology.mockReturnValue(
      unwrap({ target: incoming, warnings: [], sourceRevision: updated }),
    );
    render();
    await click('Проверить заново');
    expect(mock.read).toHaveBeenCalledOnce();
    expect(mock.inspectTopology).toHaveBeenCalledTimes(2);
    expect(mock.applyTopology).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain('Повторите проверку SCR');
    await click('Применить SCR');
    await click('Подтвердить');
    expect(mock.applyTopology).toHaveBeenLastCalledWith({
      ...address,
      file: { filename: 'display.scr', content: 'dGVzdA==' },
      expectedRevision: updated,
    });
  });

  it('refreshes the displayed layout if inspection used a newer revision and cancels stale confirmation', async () => {
    const refetch = vi.fn();
    const newer = 'c'.repeat(64);
    mock.query.mockReturnValue({ currentData: state, refetch });
    mock.inspectTopology.mockReturnValue(
      unwrap({ target: incoming, warnings: [], sourceRevision: newer }),
    );
    render();
    await click('Конфигурация');
    await choose('.scr', 'display.scr');
    expect(refetch).toHaveBeenCalledOnce();
    expect(button('Применить SCR').disabled).toBe(true);
    mock.query.mockReturnValue({ currentData: { ...state, revision: newer }, refetch });
    render();
    expect(button('Применить SCR').disabled).toBe(false);
    await click('Восстановить исходную схему');
    expect(buttons('Подтвердить')).toHaveLength(1);
    mock.query.mockReturnValue({ currentData: state, refetch });
    render();
    expect(buttons('Подтвердить')).toHaveLength(0);
    expect(button('Применить SCR').disabled).toBe(true);
    expect(mock.restore).not.toHaveBeenCalled();
    expect(mock.applyTopology).not.toHaveBeenCalled();
  });

  it('keeps an unknown remote host without revisions in preview mode', async () => {
    mock.remote = true;
    mock.query.mockReturnValue({ currentData: { ...state, revision: undefined } });
    mock.inspectTopology.mockReturnValue(unwrap({ target: incoming, warnings: [] }));
    render();
    await click('Конфигурация');
    await choose('.scr', 'display.scr');
    expect(container.textContent).toContain('640×128');
    expect(buttons('Применить SCR')).toHaveLength(0);
    expect(buttons('Восстановить исходную схему')).toHaveLength(0);
  });

  it.each([
    ['5.8.0', true, false],
    ['5.8.1', true, true],
    ['5.9.0', true, true],
    ['5.8.0', false, true],
  ])(
    'shows moved, added and removed cabinets for host %s, remote %s',
    async (version, remote, visible) => {
      mock.remote = remote;
      mock.sessionVersion = version;
      const region = { ...target, x: 0, y: 0, width: 40, height: 40 };
      const before = [region, { ...region, x: 40, port: 0 }];
      const after = [
        { ...region, x: 40 },
        { ...region, port: 3 },
      ];
      const layout = (cabinets: typeof before) => ({
        targets: [target],
        screens: [{ width: 80, height: 40, cards: 2, ports: [0, 1], cabinets }],
      });
      mock.query.mockReturnValue({ currentData: { ...state, current: layout(before) } });
      mock.inspectTopology.mockReturnValue(
        unwrap({ target: layout(after), warnings: [], sourceRevision: state.revision }),
      );
      render();
      await click('Конфигурация');
      await choose('.scr', 'display.scr');
      expect(container.querySelectorAll('svg[role="img"]')).toHaveLength(visible ? 2 : 0);
      if (visible) {
        expect(container.querySelector('summary')?.textContent).toContain('(3)');
        expect(container.querySelector('details')?.textContent).toContain(
          '(0, 0) · 40×40 → (40, 0) · 40×40',
        );
        expect(container.textContent).toContain('порт 1, карта 3 — удалена');
        expect(container.textContent).toContain('порт 4, карта 3 — добавлена');
        expect(container.querySelectorAll('rect[stroke="#ffb300"]')).toHaveLength(4);
      }
    },
  );

  it('distinguishes identical screen sizes with different offsets in the SCR preview', async () => {
    const [screen] = state.current.screens;
    const current = {
      ...state.current,
      screens: [{ ...screen, offset: { x: 0, y: 0 } }, screen],
    };
    const next = {
      ...current,
      screens: [{ ...screen, offset: { x: 48, y: 12 } }, screen],
    };
    mock.query.mockReturnValue({ currentData: { ...state, current } });
    mock.inspectTopology.mockReturnValue(unwrap({ target: next, warnings: [] }));
    render();
    await click('Конфигурация');
    await choose('.scr', 'display.scr');

    const offsets = (title: string) => {
      const table = container.querySelector(`table[aria-label="${title}"]`);
      expect(
        Array.from(table?.querySelectorAll('thead th') ?? [], cell => cell.textContent),
      ).toEqual(['Экран', 'Размер', 'Смещение', 'Порты', 'Карты']);
      return Array.from(
        table?.querySelectorAll('tbody td:nth-child(3)') ?? [],
        cell => cell.textContent,
      );
    };
    expect(offsets('Текущая топология')).toEqual(['0, 0', '—']);
    expect(offsets('Топология из SCR')).toEqual(['48, 12', '—']);
    expect(mock.applyTopology).not.toHaveBeenCalled();
  });

  it.each([
    { format: 'rcfgx', persist: false },
    { format: 'rcfgx', persist: true },
    { format: 'ncp', persist: false },
  ])(
    'applies $format only to selected cards with persist=$persist',
    async ({ format, persist }) => {
      mock.inspectCard.mockReturnValue(
        unwrap({ format, cabinets: [{ index: 3, name: 'Кабинет', parameterCount: 2 }] }),
      );
      render();
      await click('Конфигурация');
      await choose('.rcfgx,.ncp', `cabinet.${format}`);
      expect(button('Применить к картам').disabled).toBe(true);
      const [card, persistCheckbox] =
        cardSection().querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
      expect(card.getAttribute('aria-label')).toBe('Порт 2, карта 3');
      if (format === 'ncp') expect(persistCheckbox).toBeUndefined();
      else expect(persistCheckbox.checked).toBe(false);
      await act(() => {
        card.click();
        if (persist) persistCheckbox.click();
        return Promise.resolve();
      });
      await click('Применить к картам');
      expect(mock.applyCard).not.toHaveBeenCalled();
      await click('Подтвердить');
      expect(mock.applyCard).toHaveBeenCalledWith({
        ...address,
        file: { filename: `cabinet.${format}`, content: 'dGVzdA==' },
        cabinetIndex: 3,
        targets: [target],
        persist,
      });
    },
  );

  it.each([
    ['5.8.0', 18434, false],
    [undefined, undefined, false],
    ['5.8.1', null, true],
    ['5.8.2', 18434, true],
  ])(
    'checks remote NCP preflight support for %s with model %s',
    async (version, modelId, supported) => {
      mock.remote = true;
      mock.sessionVersion = version;
      mock.inspectCard.mockReturnValue(
        unwrap({
          format: 'ncp',
          cabinets: [{ index: 0, name: 'Профиль NCP', modelId, parameterCount: 1 }],
        }),
      );
      render();
      await click('Конфигурация');
      await choose('.rcfgx,.ncp', 'panel.ncp');
      expect(container.textContent).toContain('Профиль NCP');
      if (modelId === 18434) expect(container.textContent).toContain('A10SPro (0x4802)');
      expect(buttons('Применить к картам')).toHaveLength(supported ? 1 : 0);
      expect(container.textContent?.includes('обновите удалённый GMIB')).toBe(!supported);
      expect(
        container.textContent?.includes('совместимость с файлом нужно проверить вручную'),
      ).toBe(modelId === null);
      expect(mock.applyCard).not.toHaveBeenCalled();
    },
  );

  it('saves the verified RAM configuration with a separate confirmation without sending the file again', async () => {
    mock.applyCard.mockReturnValue(unwrap({ message: 'OK', saveToken: 'pending' }));
    mock.saveCard.mockReturnValue(unwrap({ message: 'OK' }));
    render();
    await click('Конфигурация');
    await choose('.rcfgx,.ncp', 'panel.rcfgx');
    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    act(() => checkbox.click());
    await click('Применить к картам');
    await click('Подтвердить');
    act(() => checkbox.click());
    expect(buttons('Сохранить применённые параметры')).toHaveLength(0);
    act(() => checkbox.click());
    await click('Сохранить применённые параметры');
    expect(mock.saveCard).not.toHaveBeenCalled();
    await click('Подтвердить');
    expect(mock.saveCard).toHaveBeenCalledWith({ ...address, saveToken: 'pending' });
    expect(mock.applyCard).toHaveBeenCalledOnce();
    expect(buttons('Сохранить применённые параметры')).toHaveLength(0);
  });

  it('shows the progress of the active transfer until all cards finish', async () => {
    let finish!: () => void;
    mock.applyCard.mockReturnValue({
      unwrap: () =>
        new Promise(resolve => {
          finish = () => resolve({ message: 'Готово' });
        }),
    });
    render();
    await click('Конфигурация');
    await choose('.rcfgx,.ncp', 'panel.rcfgx');
    act(() => {
      container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
    });
    await click('Применить к картам');
    await click('Подтвердить');
    render({
      ...device,
      isBusy: true,
      cardProgress: { phase: 'write', card: 3, total: 4, percent: 65 },
    });
    expect(document.body.textContent).toContain('Карта 3 из 4 · 65%');
    expect(document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe(
      '65',
    );
    await act(() => {
      finish();
      return Promise.resolve();
    });
    expect(document.body.textContent).not.toContain('Карта 3 из 4');
  });

  it('asks before overriding mismatched RCFGX settings and clears the override after use', async () => {
    mock.applyCard.mockReturnValueOnce({
      unwrap: () =>
        Promise.reject(
          Object.assign(new Error('Conflict'), {
            status: 409,
            data: {
              code: 'rcfgx_compatibility',
              warnings: ['Карта 1/2/3 — в схеме 40×40, в файле 320×120.'],
              confirmation: 'consent',
            },
          }),
        ),
    });
    render();
    await click('Конфигурация');
    await choose('.rcfgx,.ncp', 'panel.rcfgx');
    act(() => {
      container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
    });
    await click('Применить к картам');
    await click('Подтвердить');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('в схеме 40×40');
    expect(mock.applyCard).toHaveBeenCalledOnce();
    await click('Всё равно применить');
    expect(mock.applyCard.mock.calls[1][0]).toMatchObject({ compatibilityConfirmation: 'consent' });
    await click('Применить к картам');
    await click('Подтвердить');
    expect(mock.applyCard.mock.calls[2][0]).not.toHaveProperty('compatibilityConfirmation');
  });

  it.each([
    {
      commands: ['store'],
      preview: null,
      confirmation: 'Команды NCP сохранят параметры во флеш-память выбранных карт.',
    },
    {
      commands: ['erase'],
      preview: 'Команды NCP очистят флеш-память выбранных карт.',
      confirmation: 'Команды NCP очистят флеш-память выбранных карт.',
    },
    {
      commands: ['erase', 'store'],
      preview: 'Команды NCP очистят флеш-память выбранных карт.',
      confirmation: 'Команды NCP очистят флеш-память выбранных карт и сохранят параметры.',
    },
  ])('previews and confirms NCP $commands', async ({ commands, preview, confirmation }) => {
    const normalCabinet = { index: 4, name: 'Без команд флеш-памяти', parameterCount: 1 };
    mock.inspectCard
      .mockReturnValueOnce(
        unwrap({
          format: 'ncp',
          cabinets: [
            {
              index: 1,
              name: 'С командами флеш-памяти',
              parameterCount: commands.length,
              flashOperations: commands.map(kind => ({ kind })),
            },
            normalCabinet,
          ],
        }),
      )
      .mockReturnValueOnce(unwrap({ format: 'ncp', cabinets: [normalCabinet] }));
    const chooseCabinet = async (label: string) => {
      await act(() => {
        container
          .querySelector('[role="combobox"]')
          ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        return Promise.resolve();
      });
      const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
        item => item.textContent === label,
      );
      expect(option).toBeDefined();
      await act(() => {
        option?.click();
        return Promise.resolve();
      });
    };
    const prepareConfirmation = async () => {
      await act(() => {
        container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
        return Promise.resolve();
      });
      await click('Применить к картам');
    };
    const previewMessage = () => container.querySelector('[role="alert"]')?.textContent ?? null;
    render();
    await click('Конфигурация');
    await choose('.rcfgx,.ncp', 'mixed.ncp');
    await chooseCabinet('С командами флеш-памяти');
    expect(previewMessage()).toBe(preview);
    await prepareConfirmation();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(confirmation);
    await click('Отмена');
    expect(mock.applyCard).not.toHaveBeenCalled();
    await click('Применить к картам');
    await click('Подтвердить');
    expect(mock.applyCard.mock.calls[0]?.[0]).toMatchObject({
      cabinetIndex: 1,
      targets: [target],
      confirmEmbeddedFlash: true,
      persist: false,
    });

    await chooseCabinet('Без команд флеш-памяти');
    expect(previewMessage()).toBeNull();
    expect(button('Применить к картам').disabled).toBe(true);
    await prepareConfirmation();
    await click('Подтвердить');
    expect(mock.applyCard.mock.calls[1]?.[0]).not.toHaveProperty('confirmEmbeddedFlash');

    await chooseCabinet('С командами флеш-памяти');
    expect(previewMessage()).toBe(preview);
    await choose('.rcfgx,.ncp', 'normal.ncp');
    expect(previewMessage()).toBeNull();
    expect(button('Применить к картам').disabled).toBe(true);
  });

  it('selects one port independently on each sender and keeps individual card edits', async () => {
    const another = { ...target, receivingCard: 3 };
    const otherSender = { ...target, sender: 1 };
    mock.query.mockReturnValue({
      currentData: {
        ...state,
        current: { ...state.current, targets: [target, another, otherSender] },
      },
    });
    render();
    await click('Конфигурация');
    await choose('.rcfgx,.ncp', 'cards.rcfgx');
    const [firstPort, firstCard, , secondPort] =
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    act(() => firstPort.click());
    expect(firstPort.getAttribute('aria-label')).toBe('Контроллер 1, порт 2');
    expect(firstPort.checked).toBe(true);
    expect(firstCard.checked).toBe(true);
    expect(secondPort.checked).toBe(false);
    act(() => firstCard.click());
    expect(firstPort.dataset.indeterminate).toBe('true');
    act(() => secondPort.click());
    await click('Применить к картам');
    await click('Подтвердить');
    expect(mock.applyCard.mock.calls[0][0]).toMatchObject({ targets: [another, otherSender] });
  });

  it('keeps the preview authorization across tabs but resets on a revision change', async () => {
    const second = { sender: 1, port: 8, receivingCard: 9 };
    const current = { ...state.current, targets: [target, second] };
    mock.query.mockReturnValue({ currentData: { ...state, current } });
    render();
    await click('Конфигурация');
    expect(mock.calibration).not.toHaveBeenCalled();
    const check = () => button('Проверить платы');
    const selectAll = check()
      .closest('section')!
      .querySelector<HTMLInputElement>('input[aria-label="Все карты"]')!;
    act(() => selectAll.click());
    const cards = current.targets.map(card => ({
      target: card,
      source: { source: 'module-flash' },
      flash: { status: 'ready', verification: 'coefficients', modules: [] },
    }));
    mock.calibration
      .mockReturnValueOnce(unwrap({ stage: 'check', token: 'checked', cards }))
      .mockReturnValueOnce(unwrap({ stage: 'load', token: 'loaded', cards }));
    await click('Проверить платы');
    await click('Загрузить с плат');
    expect(mock.calibration).toHaveBeenLastCalledWith({
      ...address,
      expectedRevision: state.revision,
      targets: current.targets,
      stage: 'load',
      token: 'checked',
    });
    await click('Свойства');
    await click('Конфигурация');
    expect(button('Сохранить во флеш-память').disabled).toBe(false);
    mock.query.mockReturnValue({ currentData: { ...state, current, revision: 'b'.repeat(64) } });
    render({ ...device });
    expect(check().disabled).toBe(true);
    expect(buttons('Сохранить во флеш-память')).toHaveLength(0);
    expect(mock.calibration).toHaveBeenCalledTimes(2);
  });

  it('keeps the file preview and explicit card selection while switching tabs', async () => {
    const otherTarget = { sender: 1, port: 0, receivingCard: 0 };
    mock.query.mockReturnValue({
      currentData: { ...state, current: { ...state.current, targets: [target, otherTarget] } },
    });
    render();
    await click('Конфигурация');
    await choose('.rcfgx,.ncp', 'cabinet.rcfgx');
    const selectAll = () =>
      Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).find(
        input => input.closest('label')?.textContent === 'Все карты',
      );
    expect(selectAll()?.checked).toBe(false);
    await act(() => {
      selectAll()?.click();
      return Promise.resolve();
    });
    await click('Свойства');
    expect(mock.query.mock.calls.at(-1)?.[1]).toMatchObject({ skip: true });
    await click('Конфигурация');
    expect(selectAll()?.checked).toBe(true);
    await click('Применить к картам');
    await click('Подтвердить');
    expect(mock.applyCard.mock.calls[0]?.[0]).toMatchObject({
      targets: [target, otherTarget],
    });
  });

  it('ignores a file read after a new file is picked or the connection changes', async () => {
    let finishRead: (file: { filename: string; content: string }) => void = () => undefined;
    const slowRead = () =>
      new Promise(resolve => {
        finishRead = resolve;
      });
    mock.read.mockImplementationOnce(slowRead);
    render();
    await click('Конфигурация');
    await choose('.scr', 'slow.scr');
    expect(container.querySelector('[aria-label="Чтение файла"]')?.closest('section')).toBe(
      container.querySelector('input[accept=".scr"]')?.closest('section'),
    );
    await choose('.scr', 'current.scr');
    await act(() => {
      finishRead({ filename: 'slow.scr', content: 'old' });
      return Promise.resolve();
    });
    expect(mock.inspectTopology).toHaveBeenCalledTimes(1);

    mock.read.mockImplementationOnce(slowRead);
    await choose('.scr', 'previous-connection.scr');
    render({ ...device, configurationId: 'reconnected' });
    await act(() => {
      finishRead({ filename: 'previous-connection.scr', content: 'old' });
      return Promise.resolve();
    });
    expect(mock.inspectTopology).toHaveBeenCalledTimes(1);
    expect(container.querySelector('table[aria-label="Топология из SCR"]')).toBeNull();
  });
});
