import { expect, it } from 'vitest';

import { formatNcpCardModel, formatReceivingCardModel } from '/@common/receivingCardModel';

it('shows catalog names and zero-padded model IDs including hardware variant zero', () => {
  expect(formatReceivingCardModel(0x4508)).toBe('A5S (0x4508)');
  expect(formatReceivingCardModel(16646, 0)).toBe('MRV412-N (0x4106)');
  expect(formatReceivingCardModel(0x1234)).toBe('0x1234');
});

it('preserves file labels and avoids repeating equivalent catalog names', () => {
  expect(formatNcpCardModel(null, 'Custom')).toBe('Custom');
  expect(formatNcpCardModel(0x4802, 'A10s Pro')).toBe('A10s Pro (0x4802)');
  expect(formatNcpCardModel(0x1234, 'Custom')).toBe('Custom (0x1234)');
  expect(formatNcpCardModel(0x4508, 'Custom')).toBe('Custom · A5S (0x4508)');
});
