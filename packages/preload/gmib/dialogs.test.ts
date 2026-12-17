import { beforeEach, expect, it, vi } from 'vitest';

import { MAX_CLASSIC_FILE_BYTES } from '/@common/classicConfiguration';

import { selectTaurusCardFile } from './dialogs';

const mocks = vi.hoisted(() => ({ sendSync: vi.fn(), read: vi.fn(), stat: vi.fn() }));
vi.mock('electron', () => ({ ipcRenderer: { sendSync: mocks.sendSync, on: vi.fn() } }));
vi.mock('fs', () => ({ readFileSync: mocks.read, statSync: mocks.stat, writeFileSync: vi.fn() }));
vi.mock('../common/ipcDispatch', () => ({ default: vi.fn() }));
vi.mock('/@renderer/store/currentSlice', () => ({}));
vi.mock('/@renderer/store/mibsSlice', () => ({}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.stat.mockReturnValue({ size: 2, isFile: () => true });
});

it.each(['RCFGX', 'oscfg'])('reads only the native selection for %s', extension => {
  const filename = 'card.' + extension;
  mocks.sendSync.mockReturnValueOnce(['/selected/' + filename]);
  mocks.read.mockReturnValue(Buffer.from([0, 255]));
  // Extra arguments crossing the JS bridge cannot supply a path.
  expect(Reflect.apply(selectTaurusCardFile, undefined, ['/ignored.rcfgx'])).toEqual({
    filename,
    content: 'AP8=',
  });
  expect(mocks.read).toHaveBeenCalledWith('/selected/' + filename);
});

it('preserves NCP paths and cancellation without reading bytes', () => {
  mocks.sendSync.mockReturnValueOnce(['/selected/a.NCP']);
  expect(selectTaurusCardFile()).toEqual({ ncpPath: '/selected/a.NCP' });
  expect(selectTaurusCardFile()).toBeUndefined();
  expect(mocks.stat).not.toHaveBeenCalled();
  expect(mocks.read).not.toHaveBeenCalled();
});

it('rejects unsupported extensions and checks size before and after reading', () => {
  mocks.sendSync.mockReturnValueOnce(['/selected/a.json']);
  expect(selectTaurusCardFile()).toBeUndefined();
  expect(mocks.stat).not.toHaveBeenCalled();
  mocks.sendSync.mockReturnValueOnce(['/selected/a.rcfgx']);
  mocks.stat.mockReturnValueOnce({ size: MAX_CLASSIC_FILE_BYTES + 1, isFile: () => true });
  expect(selectTaurusCardFile()).toBeUndefined();
  expect(mocks.read).not.toHaveBeenCalled();
  mocks.sendSync.mockReturnValueOnce(['/selected/a.oscfg']);
  mocks.read.mockReturnValueOnce({ length: MAX_CLASSIC_FILE_BYTES + 1 });
  expect(selectTaurusCardFile()).toBeUndefined();
  expect(mocks.sendSync.mock.calls.filter(([channel]) => channel === 'showErrorBox')).toHaveLength(
    3,
  );
});
