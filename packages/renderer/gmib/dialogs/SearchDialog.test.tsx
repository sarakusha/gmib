import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import SearchDialog from './SearchDialog';

vi.mock('../components/DeviceIcon', () => ({ default: () => null }));
vi.mock('../util/useDefaultKeys', () => ({ default: vi.fn() }));
vi.mock('../store/sessionSlice', () => ({ resetDetected: vi.fn() }));
vi.mock('../store/selectors', () => ({
  selectFinder: () => ({ isSearching: false, detected: [] }),
  selectLinks: () => [{ id: 'usb', address: '::1:01' }],
}));
vi.mock('../store', () => ({
  useSelector: (selector: (state: unknown) => unknown) => selector({ mibs: { types: [] } }),
  useDevices: () => [],
  useDispatch: () => vi.fn(),
}));

it('distinguishes an invalid NiBUS address from unavailable transport in either mode', async () => {
  const findDevices = vi.fn().mockRejectedValue(new Error('closed\nprivate path'));
  vi.stubGlobal('nibus', { findDevices, cancelSearch: vi.fn() });
  const root = createRoot(document.createElement('div'));
  const click = async (label: string) => {
    const button = [...document.body.querySelectorAll('button')].find(
      item => item.textContent === label,
    );
    expect(button).toBeDefined();
    await act(async () => {
      button?.click();
      await Promise.resolve();
    });
  };
  const error = () => document.body.querySelector('[role=alert]')?.textContent;
  try {
    act(() => root.render(<SearchDialog open close={vi.fn()} />));
    await click('Начать');
    expect(error()).toBe('Проверьте подключение к шине NiBUS.');
    await click('По адресу');
    expect(error()).toBeUndefined();
    const address = document.body.querySelector<HTMLInputElement>('#address')!;
    address.value = 'invalid';
    await click('Начать');
    expect(error()).toBe('Проверьте адрес NiBUS.');
    expect(findDevices).toHaveBeenCalledOnce();
    address.value = '::1:02';
    await click('Начать');
    expect(error()).toBe('Проверьте подключение к шине NiBUS.');
    expect(address.getAttribute('aria-invalid')).toBe('false');
    expect(findDevices).toHaveBeenLastCalledWith({ address: '::1:02', owners: ['usb'] });
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
