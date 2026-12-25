import { expect, it } from 'vitest';

import { getMinihostGrid, type ValueState, type ValueType } from '/@common/helpers';

const state = (value: ValueType): ValueState => ({ status: 'succeeded', value, raw: value });
const defaults = { columns: 24, rows: 32, maxColumns: 24, maxRows: 32 };

it('rounds partial modules up and limits each axis to the reported capacity', () => {
  const geometry = {
    hres: 65,
    vres: 97,
    moduleHres: 32,
    moduleVres: 32,
    maxModulesH: 32,
    maxModulesV: 3,
  };
  const props = Object.fromEntries(
    Object.entries(geometry).map(([name, value]) => [name, state(value)]),
  );
  const expected = { columns: 3, rows: 3, maxColumns: 32, maxRows: 3 };
  expect(getMinihostGrid(geometry)).toEqual(expected);
  expect(getMinihostGrid(props)).toEqual(expected);
});

it('uses the available limit on an unknown axis without discarding the other axis', () => {
  expect(getMinihostGrid({ hres: 64, moduleHres: 32, maxModulesV: 40 })).toEqual({
    columns: 2,
    rows: 40,
    maxColumns: 24,
    maxRows: 40,
  });
  expect(getMinihostGrid({ maxModulesH: 1, maxModulesV: 1 })).toEqual({
    columns: 1,
    rows: 1,
    maxColumns: 1,
    maxRows: 1,
  });
  expect(getMinihostGrid({})).toEqual(defaults);
});

it.each([0, -1, 0.5, NaN, Infinity, '32', false, null])(
  'ignores invalid dimensions and limits (%s)',
  value => {
    expect(
      getMinihostGrid({
        hres: value,
        moduleHres: 32,
        maxModulesH: state(value),
        vres: state(64),
        moduleVres: state(value),
        maxModulesV: value,
      }),
    ).toEqual(defaults);
  },
);

it('rejects limits outside the range of the NiBUS module count fields', () => {
  expect(getMinihostGrid({ maxModulesH: 255, maxModulesV: state(256) })).toEqual({
    columns: 255,
    rows: 32,
    maxColumns: 255,
    maxRows: 32,
  });
});
