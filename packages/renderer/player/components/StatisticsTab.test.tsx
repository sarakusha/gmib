import { renderToStaticMarkup } from 'react-dom/server';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PlaybackStatistics } from '/@common/playbackStatistics';

import StatisticsTab from './StatisticsTab';
import { statisticsPeriodKey } from './statisticsPeriodPreference';

const { statisticsQuery, historyQuery, remote } = vi.hoisted(() => ({
  remote: { version: '5.6.5', isRemoteSession: true, host: 'player.test', port: 9001 },
  statisticsQuery: vi.fn(),
  historyQuery: vi.fn(),
}));
vi.mock('/@common/remote', () => remote);
vi.mock('../api/playback', () => ({
  useGetPlaybackStatisticsQuery: statisticsQuery,
  useGetPlaybackHistoryQuery: historyQuery,
}));
vi.mock('../utils', () => ({ sourceId: 7 }));

const metrics = {
  starts: 3,
  completed: 2,
  confirmed: 1,
  partial: 1,
  unconfirmed: 0,
  playedMs: 8_000_000,
  errors: 1,
  skipped: 1,
  interrupted: 0,
  successfulMs: 7800000,
};
const data: PlaybackStatistics = {
  playerId: 7,
  timeZone: 'Europe/Moscow',
  today: '2026-10-09',
  generatedAt: '2026-10-09T10:00:00Z',
  requestedDates: { from: '2026-10-03', to: '2026-10-09' },
  requested: { from: '2026-10-02T21:00:00Z', to: '2026-10-09T21:00:00Z' },
  available: { from: '2026-10-04T05:00:00Z', to: '2026-10-09T10:00:00Z' },
  effective: { from: '2026-10-04T05:00:00Z', to: '2026-10-09T10:00:00Z' },
  clipped: true,
  totals: metrics,
  rows: [{ ...metrics, mediaId: 'clip-1', filename: 'promo.mp4' }],
  outputs: [
    {
      ...metrics,
      id: 1,
      name: 'Новый плеер - Вывод',
      display: -1,
      resolvedDisplayId: 1,
      reasons: [{ reason: 'hidden', count: 1 }],
    },
    {
      ...metrics,
      id: 2,
      name: 'Резервный',
      display: 3,
      reasons: [{ reason: 'missing', count: 1 }],
    },
  ],
  days: [
    { ...metrics, date: '2026-10-08', hasRecords: false, completed: 0, confirmed: 0 },
    { ...metrics, date: '2026-10-09', hasRecords: true },
  ],
  quality: {
    ignoredLegacyRecords: 1,
    invalidRecords: 0,
    incompleteAttempts: 0,
    unreadableFiles: 0,
  },
};

describe('StatisticsTab', () => {
  beforeEach(() => {
    remote.version = '5.6.5';
    remote.isRemoteSession = true;
    remote.host = 'player.test';
    window.localStorage.clear();
    statisticsQuery
      .mockReset()
      .mockReturnValue({ currentData: data, isLoading: false, isError: false });
    historyQuery
      .mockReset()
      .mockReturnValue({ currentData: undefined, isLoading: false, isError: false });
  });

  it('renders host data and a scrollable daily chart with a fixed bar width', () => {
    const html = renderToStaticMarkup(<StatisticsTab />);
    expect(statisticsQuery).toHaveBeenCalledWith({ playerId: 7 }, expect.any(Object));
    expect(historyQuery).toHaveBeenCalledWith(
      expect.objectContaining({ playerId: 7, mediaId: '' }),
      expect.objectContaining({ skip: true }),
    );
    expect(html).toContain('promo.mp4');
    expect(html).toContain('02:13:20 / 02:10:00');
    expect(html).toContain('Часть периода вне доступного журнала');
    expect(html).toContain('График подтверждённых показов, прокрутка по горизонтали');
    expect(html).toContain('data-bar-min-width="80"');
    expect(html).toContain('нет записей');
    expect(html).toContain('Новый плеер - Вывод · Основной дисплей');
    expect(html).toContain('Резервный · Выбранный дисплей');
    expect(html).toContain('выход скрыт: 1');
    expect(html).not.toContain('Качество журнала');
    expect(html).not.toContain('Попыток с неполными данными');
  });

  it('shows five content metrics and sorts the error pair by errors then skips', () => {
    statisticsQuery.mockReturnValue({
      currentData: {
        ...data,
        rows: [
          { ...data.rows[0], errors: 3, skipped: 0 },
          { ...metrics, mediaId: 'clip-2', filename: 'second.mp4', errors: 2, skipped: 2 },
          { ...metrics, mediaId: 'clip-3', filename: 'third.mp4', errors: 3, skipped: 1 },
        ],
      },
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      act(() => root.render(<StatisticsTab />));
      const table = container.querySelector('table')!;
      const headers = Array.from(table.querySelectorAll('thead th'));
      expect(headers.map(cell => cell.textContent)).toEqual([
        'Ролик',
        'Запуски',
        'Завершено',
        'Подтверждено',
        'Время',
        'Ошибки / Пропуски',
      ]);
      const sortLabel = headers[5].querySelector<HTMLElement>('[role="button"]')!;
      const pairs = () =>
        Array.from(table.querySelectorAll('tbody td:last-child'), cell => cell.textContent);
      act(() => sortLabel.click());
      expect(pairs()).toEqual(['3 / 1', '3 / 0', '2 / 2']);
      act(() => sortLabel.click());
      expect(pairs()).toEqual(['2 / 2', '3 / 0', '3 / 1']);

      const quality = container.querySelector('details');
      expect(quality?.open).toBe(false);
      const summary = quality?.querySelector('summary');
      expect(summary?.textContent).toBe('Качество вывода');
      act(() => summary?.click());
      expect(quality?.open).toBe(true);
      expect(quality?.textContent).toContain('Частично: 1 · Не подтверждено: 0');
    } finally {
      act(() => root.unmount());
    }
  });

  it.each([
    { version: '5.6.5', isRemoteSession: true, durationBasis: 'wall-clock', expected: false },
    { version: '5.6.6', isRemoteSession: true, durationBasis: 'wall-clock', expected: true },
    { version: '5.7.0', isRemoteSession: true, durationBasis: 'wall-clock', expected: true },
    { version: '5.6.5', isRemoteSession: false, durationBasis: 'wall-clock', expected: true },
    {
      version: '5.6.6-test.20261010.1',
      isRemoteSession: true,
      durationBasis: undefined,
      expected: false,
    },
    { version: '5.7.0', isRemoteSession: true, durationBasis: undefined, expected: false },
  ] as const)(
    'explains wall duration only when host version and response agree: $version, $isRemoteSession, $durationBasis',
    ({ version, isRemoteSession, durationBasis, expected }) => {
      remote.version = version;
      remote.isRemoteSession = isRemoteSession;
      statisticsQuery.mockReturnValue({ currentData: { ...data, durationBasis } });
      const html = renderToStaticMarkup(<StatisticsTab />);
      const explanation = 'От начала до исхода, включая паузы и ожидание кадров.';
      if (expected) {
        expect(html).toContain(explanation);
        expect(html).toContain('полностью подтверждённые завершения');
      } else {
        expect(html).not.toContain(explanation);
        expect(html).toContain('Общее — все попытки. Исправный вывод — только завершённые.');
      }
      expect(statisticsQuery).toHaveBeenCalledWith(
        expect.objectContaining({ playerId: 7 }),
        expect.any(Object),
      );
      expect(historyQuery).toHaveBeenCalledWith(
        expect.objectContaining({ playerId: 7, mediaId: '' }),
        expect.objectContaining({ skip: true }),
      );
    },
  );

  it('skips both queries when mounted directly on an older remote host', () => {
    remote.version = '5.6.4';
    const html = renderToStaticMarkup(<StatisticsTab />);
    expect(html).toContain('Обновите GMIB на устройстве');
    expect(statisticsQuery).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ skip: true }),
    );
    expect(historyQuery).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ skip: true }),
    );
    expect(html).not.toContain('promo.mp4');
  });

  it('does not repeat boundaries when all available history is included', () => {
    statisticsQuery.mockReturnValue({ currentData: { ...data, effective: data.available } });
    const html = renderToStaticMarkup(<StatisticsTab />);
    expect(html).toContain('Часть периода вне доступного журнала');
    expect(html).not.toContain('Показан интервал');
  });

  it('retains actual boundaries when only part of the available history is included', () => {
    statisticsQuery.mockReturnValue({
      currentData: {
        ...data,
        effective: { ...data.effective!, from: '2026-10-08T21:00:00Z' },
      },
    });
    const html = renderToStaticMarkup(<StatisticsTab />);
    expect(html).toContain('Показан интервал 09.10.2026, 00:00:00');
  });

  it('reports incomplete attempts without obsolete file parsing counters', () => {
    statisticsQuery.mockReturnValue({
      currentData: { ...data, quality: { ...data.quality, incompleteAttempts: 2 } },
      isLoading: false,
      isError: false,
    });
    const html = renderToStaticMarkup(<StatisticsTab />);
    expect(html).toContain('Попыток с неполными данными — 2');
    expect(html).toContain('не считаются успешными показами');
    expect(html).not.toContain('устаревших записей');
    expect(html).not.toContain('нечитаемых файлов');
  });

  it('explains an absent endpoint when the host version is unknown', () => {
    remote.version = '';
    statisticsQuery.mockReturnValue({
      currentData: undefined,
      isLoading: false,
      isError: true,
      error: { status: 404 },
    });
    const html = renderToStaticMarkup(<StatisticsTab />);
    expect(html).toContain('Обновите GMIB на устройстве');
  });

  it('requests today from the host immediately and keeps it relative on refresh', async () => {
    remote.version = '5.6.6';
    const refetch = vi.fn().mockResolvedValue({ data });
    statisticsQuery.mockReturnValue({
      currentData: data,
      isLoading: false,
      isError: false,
      refetch,
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<StatisticsTab />));

    const refresh = [...container.querySelectorAll('button')].find(
      button => button.textContent?.trim() === 'Обновить',
    );
    await act(async () => {
      refresh?.click();
      await Promise.resolve();
    });

    expect(refetch).toHaveBeenCalledTimes(1);
    expect(statisticsQuery).toHaveBeenLastCalledWith(
      { playerId: 7, preset: 'today' },
      expect.any(Object),
    );
    for (const [args] of statisticsQuery.mock.calls)
      expect(args).toEqual({ playerId: 7, preset: 'today' });
    const today = [...container.querySelectorAll('button')].find(
      button => button.textContent?.trim() === 'Сегодня',
    );
    expect(today?.getAttribute('aria-pressed')).toBe('true');
    act(() => root.unmount());
    container.remove();
  });

  it('advances an explicit preset range when refresh crosses midnight', async () => {
    const refreshedData = {
      ...data,
      today: '2026-10-10',
      requestedDates: { from: '2026-10-03', to: '2026-10-09' },
    };
    const refetch = vi.fn().mockResolvedValue({ data: refreshedData });
    statisticsQuery.mockReturnValue({
      currentData: data,
      isLoading: false,
      isError: false,
      refetch,
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<StatisticsTab />));

    const week = [...container.querySelectorAll('button')].find(
      button => button.textContent?.trim() === '7 дней',
    );
    act(() => week?.click());
    const refresh = [...container.querySelectorAll('button')].find(
      button => button.textContent?.trim() === 'Обновить',
    );
    await act(async () => {
      refresh?.click();
      await Promise.resolve();
    });

    expect(statisticsQuery).toHaveBeenLastCalledWith(
      { playerId: 7, from: '2026-10-04', to: '2026-10-10' },
      expect.any(Object),
    );
    act(() => root.unmount());
    container.remove();
  });

  it('passes the selected output to statistics and history queries', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<StatisticsTab />));
    const select = container.querySelector('[role="combobox"]');
    expect(select).not.toBeNull();
    act(() => {
      select?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    const option = [...document.querySelectorAll('[role="option"]')].find(item =>
      item.textContent?.includes('Основной'),
    );
    expect(option).toBeDefined();
    act(() => {
      option?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(statisticsQuery).toHaveBeenLastCalledWith(
      { playerId: 7, outputId: 1, from: data.today, to: data.today },
      expect.any(Object),
    );
    expect(historyQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ outputId: 1 }),
      expect.any(Object),
    );
    act(() => root.unmount());
    container.remove();
  });

  it.each(['yesterday', 'week'] as const)(
    'restores %s after reopening and keeps it relative across days',
    preset => {
      remote.version = '5.6.6';
      const container = document.createElement('div');
      document.body.append(container);
      let root = createRoot(container);
      act(() => root.render(<StatisticsTab />));
      const label = preset === 'week' ? '7 дней' : 'Вчера';
      const button = [...container.querySelectorAll('button')].find(
        item => item.textContent?.trim() === label,
      );
      act(() => button?.click());
      expect(statisticsQuery).toHaveBeenLastCalledWith({ playerId: 7, preset }, expect.any(Object));
      act(() => root.unmount());
      statisticsQuery
        .mockClear()
        .mockReturnValue({ currentData: { ...data, today: '2026-10-10' } });
      root = createRoot(container);
      act(() => root.render(<StatisticsTab />));
      expect(statisticsQuery.mock.calls[0][0]).toEqual({ playerId: 7, preset });
      expect(
        [...container.querySelectorAll('button')]
          .find(item => item.textContent?.trim() === label)
          ?.getAttribute('aria-pressed'),
      ).toBe('true');
      act(() => root.unmount());
      container.remove();
    },
  );

  it('uses custom dates only for the current view and restores today afterwards', () => {
    remote.version = '5.6.6';
    const key = statisticsPeriodKey(remote.host, remote.port, 7);
    window.localStorage.setItem(key, JSON.stringify({ preset: 'week' }));
    const container = document.createElement('div');
    document.body.append(container);
    let root = createRoot(container);
    act(() => root.render(<StatisticsTab />));
    const custom = [...container.querySelectorAll('button')].find(
      item => item.textContent?.trim() === 'Период',
    );
    act(() => custom?.click());
    const apply = [...container.querySelectorAll('button')].find(
      item => item.textContent?.trim() === 'Показать',
    );
    act(() => apply?.click());
    expect(statisticsQuery).toHaveBeenLastCalledWith(
      { playerId: 7, ...data.requestedDates },
      expect.any(Object),
    );
    expect(JSON.parse(window.localStorage.getItem(key)!)).toEqual({ preset: 'today' });
    act(() => root.unmount());
    statisticsQuery.mockClear();
    root = createRoot(container);
    act(() => root.render(<StatisticsTab />));
    expect(statisticsQuery.mock.calls[0][0]).toEqual({ playerId: 7, preset: 'today' });
    expect(container.querySelector('input[type="date"]')).toBeNull();
    act(() => root.unmount());
    container.remove();
  });

  it.each(['5.6.5', ''])('uses explicit dates for an older or unknown host: %s', version => {
    remote.version = version;
    window.localStorage.setItem(
      statisticsPeriodKey(remote.host, remote.port, 7),
      JSON.stringify({ preset: 'yesterday' }),
    );
    const container = document.createElement('div');
    const root = createRoot(container);
    act(() => root.render(<StatisticsTab />));
    for (const [args] of statisticsQuery.mock.calls) expect(args).not.toHaveProperty('preset');
    expect(statisticsQuery).toHaveBeenLastCalledWith(
      { playerId: 7, from: '2026-10-08', to: '2026-10-08' },
      expect.any(Object),
    );
    act(() => root.unmount());
  });

  it('labels an observed empty output list in history', () => {
    historyQuery.mockReturnValue({
      currentData: {
        entries: [
          {
            playbackId: 'attempt-1',
            mediaId: 'clip-1',
            filename: 'promo.mp4',
            timestamp: '2026-10-09T10:00:00Z',
            outcome: 'completed',
            playedMs: 1000,
            successfulMs: 0,
            outputResult: { status: 'unconfirmed', outputs: [], reasons: ['missing'] },
            skipped: false,
            events: [
              { event: 'started', timestamp: '2026-10-09T10:00:00Z', output: { outputs: [] } },
            ],
          },
        ],
        total: 1,
        offset: 0,
        limit: 20,
      },
      isFetching: false,
      isError: false,
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<StatisticsTab />));
    const row = [...container.querySelectorAll('button')].find(
      button => button.textContent === 'promo.mp4',
    );
    act(() => {
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Частично: 1 · Не подтверждено: 0');
    expect(dialog?.textContent).toContain('выходы не настроены');
    act(() => root.unmount());
    container.remove();
  });
});
