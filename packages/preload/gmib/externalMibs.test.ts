import { Devices, findMibByType } from '@nibus/core';
import { expect, it, vi } from 'vitest';

import { getMibKey, initializeExternalMibs } from './externalMibs';

const mock = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(), dispatch: vi.fn() }));
vi.mock('electron', () => ({ ipcRenderer: mock }));
vi.mock('../common/ipcDispatch', () => ({ default: mock.dispatch }));

const sample = (id: number) => ({
  name: 'field-device',
  data: {
    device: 'Example',
    types: {
      Example: {
        annotation: 'Пример',
        appinfo: { mib_version: '1', device_type: '0xfee2' },
        properties: {
          state: { type: 'xs:short', appinfo: { nms_id: id, access: 'r' }, annotation: 'Статус' },
        },
      },
    },
  },
});

it('restores MIBs before discovery and updates search and metadata on import', async () => {
  mock.invoke.mockResolvedValue([sample(1)]);
  await initializeExternalMibs();
  expect(mock.invoke).toHaveBeenCalledWith('getExternalMibs');
  expect(findMibByType(0xfee2)).toBe('field-device');
  const devices = new Devices();
  const old = devices.create('::12', 0xfee2);
  const oldKey = getMibKey(Object.getPrototypeOf(old), 'field-device');
  const [channel, register] = mock.on.mock.calls[0];
  expect(channel).toBe('externalMib');
  register({}, sample(2));
  expect(mock.dispatch).toHaveBeenLastCalledWith({
    type: 'mibs/setMibTypes',
    payload: expect.arrayContaining([{ name: 'field-device', value: String(0xfee2) }]),
  });
  const current = devices.create('::13', 0xfee2);
  expect(current.getId('state')).toBe(2);
  expect(old.getId('state')).toBe(1);
  expect(getMibKey(Object.getPrototypeOf(current), 'field-device')).not.toBe(oldKey);
});
