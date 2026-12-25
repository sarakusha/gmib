import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import NovastarDeviceTab from './NovastarDeviceTab';
import type { Novastar } from '/@common/novastar';

const write = vi.hoisted(() => vi.fn());
vi.mock('../api/novastar', () => ({
  useLoginTaurusMutation: () => [vi.fn(), {}],
  useSetBrightnessMutation: () => [write],
  useSetTaurusDisplayModeMutation: () => [vi.fn(), {}],
}));
vi.mock('../providers/TaurusRoutesProvider', () => ({ useTaurusUsb: () => undefined }));
vi.mock('../providers/ToolbarProvider', () => ({ useToolbar: () => [null, vi.fn()] }));
vi.mock('../store', () => ({ useSelector: () => 'devices', useDispatch: () => vi.fn() }));
vi.mock('../store/selectors', () => ({ selectCurrentTab: vi.fn() }));
vi.mock('./NovastarToolbar', () => ({ default: () => null }));

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
const field = () => container.querySelector<HTMLInputElement>('input[name="taurusBrightness"]')!;
const alertText = () => container.querySelector('[role="alert"]')?.textContent;
const send = () => act(() => vi.advanceTimersByTimeAsync(750));
const edit = (value: string) => {
  const input = field();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const render = (props: Partial<NonNullable<Novastar['taurus']>> = {}) => {
  const taurus = {
    serialNumber: 'AX1234',
    aliasName: 'Player',
    productName: 'TB60',
    address: '192.0.2.1',
    port: 16603,
    platform: 'Taurus',
    width: 640,
    height: 480,
    authenticated: true,
    passwordRequired: false,
    brightness: 80,
    ...props,
  };
  const device = {
    path: `taurus:${taurus.serialNumber}`,
    isBusy: false,
    connected: taurus.authenticated,
    taurus,
  };
  act(() => root.render(<NovastarDeviceTab device={device} selected />));
};

beforeEach(() => {
  vi.useFakeTimers();
  write.mockReset().mockReturnValue({ unwrap: () => Promise.resolve() });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

it('shows the server reason below brightness and restores the latest reading until retry', async () => {
  write.mockReturnValueOnce({
    unwrap: vi.fn().mockRejectedValue({
      status: 'PARSING_ERROR',
      originalStatus: 409,
      data: 'Нет соединения с Taurus',
    }),
  });
  render();
  edit('4');
  edit('41');
  render({ brightness: 73 });
  expect(field().value).toBe('41');
  await send();
  expect(write).toHaveBeenCalledExactlyOnceWith({
    path: 'taurus:AX1234',
    screen: -1,
    value: 41,
    persist: true,
  });
  expect(field().value).toBe('73');
  expect(
    field().closest('tr')?.nextElementSibling?.querySelector('[role="alert"]')?.textContent,
  ).toContain('Нет соединения с Taurus');
  edit('55');
  expect(alertText()).toBeUndefined();
  await send();
  expect(field().value).toBe('55');
});

it('keeps an acknowledged value while waiting for device events and avoids exposing HTML', async () => {
  render();
  edit('30');
  await send();
  write.mockReturnValueOnce({
    unwrap: vi.fn().mockRejectedValue({ originalStatus: 502, data: '<html>Bad gateway</html>' }),
  });
  edit('65');
  await send();
  expect(field().value).toBe('30');
  expect(alertText()).toContain('Не удалось изменить яркость');
  expect(alertText()).not.toContain('html');
  render({ serialNumber: 'BX1234', brightness: 40 });
  expect(field().value).toBe('40');
  expect(alertText()).toBeUndefined();
});

it('ignores a delayed failure even if the same value was requested again', async () => {
  const first = Promise.withResolvers<void>();
  write.mockReturnValueOnce({ unwrap: () => first.promise });
  render();
  edit('25');
  await send();
  edit('2');
  edit('25');
  await send();
  expect(write).toHaveBeenCalledTimes(2);
  await act(() => {
    first.reject({ data: 'Старая ошибка' });
    return Promise.resolve();
  });
  expect(field().value).toBe('25');
  expect(alertText()).toBeUndefined();
});

it('ignores a late success after the latest request failed', async () => {
  const first = Promise.withResolvers<void>();
  write.mockReturnValueOnce({ unwrap: () => first.promise });
  write.mockReturnValueOnce({ unwrap: vi.fn().mockRejectedValue({ data: 'Ошибка записи' }) });
  render();
  edit('35');
  await send();
  edit('45');
  await send();
  await act(() => {
    first.resolve();
    return first.promise;
  });
  expect(field().value).toBe('80');
  expect(alertText()).toContain('Ошибка записи');
});

it('cancels a queued write when switching devices', async () => {
  render();
  edit('20');
  render({ serialNumber: 'BX1234', brightness: 30 });
  await send();
  expect(write).not.toHaveBeenCalled();
  expect(field().value).toBe('30');
});

it('cancels a queued write on disconnect and does not replay it on reconnect', async () => {
  render();
  edit('20');
  render({ authenticated: false });
  await send();
  expect(write).not.toHaveBeenCalled();
  expect(alertText()).toContain('Нет соединения с Taurus');
  render({ brightness: 50 });
  expect(field().value).toBe('50');
  expect(alertText()).toContain('Нет соединения с Taurus');
});

it('ignores a pending reply after reconnecting to the same player', async () => {
  const first = Promise.withResolvers<void>();
  write.mockReturnValueOnce({ unwrap: () => first.promise });
  render();
  edit('20');
  await send();
  render({ authenticated: false });
  render({ brightness: 0 });
  await act(() => {
    first.resolve();
    return first.promise;
  });
  expect(field().value).toBe('0');
  expect(alertText()).toContain('Нет соединения с Taurus');
  expect(write).toHaveBeenCalledTimes(1);
});

it('leaves an unknown brightness blank on a network failure', async () => {
  write.mockReturnValueOnce({ unwrap: vi.fn().mockRejectedValue({ status: 'FETCH_ERROR' }) });
  render({ brightness: undefined });
  expect(field().value).toBe('');
  edit('0');
  await send();
  expect(field().value).toBe('');
  expect(alertText()).toContain('Нет связи с сервером GMIB');
});
