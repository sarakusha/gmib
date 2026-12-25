import type { DeviceId } from '@nibus/core';
import { expect, it, vi } from 'vitest';

import { Minihost3Selector } from '/@common/helpers';
import Minihost3Loader from './Minihost3Loader';

const findDeviceById = vi.hoisted(() => vi.fn());
vi.mock('@nibus/core', () => ({ findDeviceById }));
vi.mock('../common/initlog', () => ({ default: { warn: vi.fn() } }));

it('keeps at most one upload in flight across three overlapping Minihost polls', async () => {
  const firstRead = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let active = 0;
  let peak = 0;
  const upload = vi.fn(async () => {
    active += 1;
    peak = Math.max(peak, active);
    firstRead.resolve();
    await release.promise;
    active -= 1;
    return Buffer.alloc(6);
  });
  findDeviceById.mockReturnValue({
    getId: (name: string) => (name === 'selector' ? 1 : 2),
    getRawValue: () => false,
    write: (...ids: number[]) => Promise.resolve(ids),
    upload,
  });
  const loader = new Minihost3Loader('test-device' as DeviceId);
  const poll = (x: number) =>
    loader.run({ xMin: x, xMax: x, yMax: 0, selectors: [Minihost3Selector.Temperature] });
  const first = poll(0);
  await firstRead.promise;
  const second = poll(1);
  const third = poll(2);
  release.resolve();
  const results = await Promise.all([first, second, third]);
  expect(peak).toBe(1);
  expect(upload).toHaveBeenCalledTimes(3);
  expect(results.map(modules => modules.map(({ x }) => x))).toEqual([[], [], [2]]);
});
