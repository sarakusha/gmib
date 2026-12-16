import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import PropertyValueCell from './PropertyValueCell';

function renderValue(value: number | null, type = 'unixTimeType', error?: string) {
  return renderToStaticMarkup(
    <PropertyValueCell
      name="ntpLastSync"
      meta={{
        id: 0x12c,
        displayName: 'Последняя синхронизация Charon',
        type,
        simpleType: 'xs:unsignedInt',
        isWritable: false,
        isReadable: true,
      }}
      state={{ value, raw: value, status: error ? 'failed' : 'succeeded', error }}
      onChangeProperty={vi.fn()}
    />,
  );
}

it('shows Unix seconds in the local time zone and distinguishes zero from an unread value', () => {
  const localSeconds = new Date(2026, 11, 16, 16, 24, 58).getTime() / 1000;
  expect(renderValue(localSeconds)).toContain('16.12.2026, 16:24:58</td>');
  expect(renderValue(0)).toContain('Ещё не было');
  expect(renderValue(null)).not.toContain('Ещё не было');
});

it('leaves ordinary counters and read errors untouched', () => {
  expect(renderValue(1797427498, 'xs:unsignedInt')).toContain('1797427498');
  expect(renderValue(0, 'unixTimeType', 'Ошибка чтения')).toContain('Ошибка чтения');
});
