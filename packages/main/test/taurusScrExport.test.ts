import { join } from 'node:path';

import {
  decodeScreenConfig,
  encodeScreenConfig,
  getCabinetPosition,
  loadScreenConfig,
} from '@novastar/screen';
import type { TaurusLedScreen } from '@novastar/taurus';
import { describe, expect, it } from 'vitest';

import { convertScrToTaurusConfiguration, verifyTaurusConfiguration } from '../src/taurusScr';
import { taurusScrConfig } from '../src/taurusScrExport';

const t60 = (): TaurusLedScreen => ({
  id: 0,
  source: 1,
  type: 1,
  columns: 2,
  rows: 4,
  offset: { x: 0, y: 0 },
  // Device metadata can name just one port even though both have connected cards.
  portNumber: 1,
  portOrder: [0],
  size: { width: 1512, height: 768 },
  receivingCards: Array.from({ length: 8 }, (_, i) => ({
    port: Math.floor(i / 4),
    connection: [1, 2, 0, 3][i % 4],
    column: i % 2,
    row: Math.floor(i / 2),
    width: 756,
    height: 192,
    x: (i % 2) * 756,
    y: Math.floor(i / 2) * 192,
    xInPort: 0,
    yInPort: 0,
  })),
});

describe('Taurus SCR export', () => {
  it('preserves both T60 port chains, receiver addresses and cabinet positions after file encoding', () => {
    const screen = t60();
    const configuration = { screens: [screen] };
    const file = decodeScreenConfig(encodeScreenConfig(taurusScrConfig(configuration)));
    verifyTaurusConfiguration(configuration, convertScrToTaurusConfiguration(file));
    for (const card of screen.receivingCards) {
      expect(getCabinetPosition(file.screens[0], 0, card.port, card.connection)).toMatchObject({
        column: card.column,
        row: card.row,
        left: card.x,
        top: card.y,
      });
    }
  });

  it('refuses to silently drop the virtual mode of an imported screen', () => {
    const config = taurusScrConfig({ screens: [t60()] });
    const screen = { ...config.screens[0], VirtualModeParams: { IsVirtualScreen: true } };
    expect(() =>
      convertScrToTaurusConfiguration({ ...config, screens: [screen] } as typeof config),
    ).toThrow('Виртуальный режим');
  });

  it('re-exports the three-port NovaLCT fixture with DVI source 255', () => {
    const file = loadScreenConfig(join(import.meta.dirname, 'fixtures', 'novastar-test.scr'));
    const configuration = convertScrToTaurusConfiguration(file);
    expect(convertScrToTaurusConfiguration(taurusScrConfig(configuration))).toEqual(configuration);
  });

  it('preserves irregular complex regions, their source and their in-port coordinates', () => {
    const screen = t60();
    screen.type = 2;
    screen.source = 4;
    screen.receivingCards = screen.receivingCards.filter(card => card.connection < 3);
    for (const card of screen.receivingCards) {
      card.xInPort = card.x + 5;
      card.yInPort = card.y + 7;
    }
    const configuration = { screens: [screen] };
    const result = convertScrToTaurusConfiguration(taurusScrConfig(configuration));
    expect(result.screens[0].receivingCards).toEqual(screen.receivingCards);
    expect(result.screens[0].source).toBe(4);
  });

  it('stores the standard screen origin and applies it to cabinet coordinates exactly once', () => {
    const screen = t60();
    screen.offset = { x: 16, y: 80 };
    const configuration = { screens: [screen] };
    const file = taurusScrConfig(configuration);
    expect(getCabinetPosition(file.screens[0], 0, 0, 1)).toMatchObject({ left: 16, top: 80 });
    verifyTaurusConfiguration(configuration, convertScrToTaurusConfiguration(file));
  });

  it.each([
    [
      'смещение',
      (draft: TaurusLedScreen) => {
        draft.type = 2;
        draft.offset.x = 16;
      },
    ],
    [
      'Тип экрана',
      (draft: TaurusLedScreen) => {
        draft.type = 3;
      },
    ],
    [
      'Источник видео',
      (draft: TaurusLedScreen) => {
        draft.source = 5;
      },
    ],
    [
      'Повтор адреса',
      (draft: TaurusLedScreen) => {
        draft.receivingCards[0].connection = 0;
      },
    ],
    [
      'пропущен адрес',
      (draft: TaurusLedScreen) => {
        draft.receivingCards[0].connection = 4;
      },
    ],
    [
      'Недопустимый адрес',
      (draft: TaurusLedScreen) => {
        draft.receivingCards[0].port = 255;
      },
    ],
    [
      'ячейке',
      (draft: TaurusLedScreen) => {
        draft.receivingCards[0].column = 1;
      },
    ],
    [
      'заполнена не полностью',
      (draft: TaurusLedScreen) => {
        draft.rows = 5;
      },
    ],
    [
      'не совпадают',
      (draft: TaurusLedScreen) => {
        draft.receivingCards[0].xInPort = 3;
      },
    ],
    [
      'не помещаются',
      (draft: TaurusLedScreen) => {
        draft.type = 2;
        draft.receivingCards[0].xInPort = 65536;
      },
    ],
    [
      'без изменений',
      (draft: TaurusLedScreen) => {
        draft.size.width = 42;
      },
    ],
  ] as const)('explains an unsupported layout (%s)', (message, change) => {
    const screen = t60();
    change(screen);
    expect(() => taurusScrConfig({ screens: [screen] })).toThrow(message);
  });
});
