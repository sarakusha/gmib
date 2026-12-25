import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import NovastarDeviceTab from './NovastarDeviceTab';
import type { Novastar, Screen } from '/@common/novastar';

const write = vi.hoisted(() => vi.fn());
vi.mock('../api/novastar', () => ({
  useLoginTaurusMutation: () => [vi.fn(), {}],
  useSetBrightnessMutation: () => [write],
  useUpdateScreensMutation: () => [write],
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
const edit = (value: string, input = field()) => {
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

describe('Classic screen properties', () => {
  const path = '192.0.2.1:5200';
  const rgbv = { overall: 128, red: 50, green: 60, blue: 70, vRed: 0 };
  const renderClassic = (values: Partial<Screen> = {}, device: Partial<Novastar> = {}) => {
    const classic: Novastar = {
      path,
      isBusy: false,
      connected: true,
      configurationId: 'original',
      info: { name: 'Controller' } as Novastar['info'],
      screens: [{ mode: 0, gamma: 2.2, rgbv, ...values } as Screen],
      ...device,
    };
    act(() => root.render(<NovastarDeviceTab device={classic} selected />));
  };
  const input = (channel = '') =>
    container.querySelector<HTMLInputElement>(
      `input[type="number"][name="0${channel ? ':' + channel : ''}"]`,
    )!;
  const advance = (ms = 200) => act(() => vi.advanceTimersByTimeAsync(ms));
  const reject = (reason: unknown) =>
    write.mockReturnValueOnce({ unwrap: vi.fn().mockRejectedValue(reason) });

  it('restores the latest gamma reading and shows a short error under that field', async () => {
    reject({ status: 504, data: '<html>Gateway timeout</html>' });
    renderClassic();
    edit('2.5', input());
    edit('2.8', input());
    await advance(199);
    expect(write).not.toHaveBeenCalled();
    renderClassic({ gamma: 1.8 });
    expect(input().value).toBe('2.8');
    await advance(1);
    expect(write).toHaveBeenCalledExactlyOnceWith({ path, screen: 0, name: 'gamma', value: 2.8 });
    expect(input().value).toBe('1.8');
    expect(
      input().closest('tr')?.nextElementSibling?.querySelector('[role="alert"]')?.textContent,
    ).toBe('Нет ответа контроллера');
    edit('2', input());
    expect(alertText()).toBeUndefined();
  });

  it('restores Video after an unacknowledged mode change', async () => {
    reject({ status: 502 });
    renderClassic();
    const mode = container.querySelector<HTMLInputElement>('input[name="0"]:not([type="number"])')!;
    edit('2', mode);
    await advance();
    expect(write).toHaveBeenCalledExactlyOnceWith({ path, screen: 0, name: 'mode', value: 2 });
    expect(mode.value).toBe('0');
    expect(
      mode.closest('tr')?.nextElementSibling?.querySelector('[role="alert"]')?.textContent,
    ).toBe('Запись не подтверждена');
  });

  it('does not resend a rejected channel with the next RGBV edit', async () => {
    reject({ status: 500, data: 'an internal transport failure\nwith sensitive details' });
    renderClassic();
    edit('200', input('red'));
    await advance();
    expect(input('red').value).toBe('50');
    expect(
      input('vRed').closest('tr')?.nextElementSibling?.querySelector('[role="alert"]')?.textContent,
    ).toBe('Ошибка передачи');
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    edit('150', input('green'));
    expect(alertText()).toBeUndefined();
    await advance();
    expect(write).toHaveBeenLastCalledWith({
      path,
      screen: 0,
      name: 'rgbv',
      value: { ...rgbv, green: 150 },
    });
  });

  it('combines channel edits with a fresh brightness reading and waits for the device event', async () => {
    renderClassic();
    edit('0', input('red'));
    edit('140', input('blue'));
    renderClassic({ rgbv: { ...rgbv, overall: 26 } });
    await advance();
    const result = { ...rgbv, overall: 26, red: 0, blue: 140 };
    expect(write).toHaveBeenCalledExactlyOnceWith({ path, screen: 0, name: 'rgbv', value: result });
    renderClassic({ rgbv: result });
    await advance(2500);
    expect(alertText()).toBeUndefined();
    expect(input('red').value).toBe('0');
    expect(input('blue').value).toBe('140');
  });

  it('keeps new channel edits while the previous write is still in flight', async () => {
    const first = Promise.withResolvers<void>();
    write.mockReturnValueOnce({ unwrap: () => first.promise });
    renderClassic();
    edit('200', input('red'));
    await advance();
    edit('150', input('green'));
    await advance();
    expect(write).toHaveBeenCalledTimes(1);
    await act(() => {
      first.reject({ status: 502 });
      return Promise.resolve();
    });
    await advance(1);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith({
      path,
      screen: 0,
      name: 'rgbv',
      value: { ...rgbv, green: 150 },
    });
    expect(input('green').value).toBe('150');
    expect(alertText()).toBeUndefined();
  });

  it('does not treat a silent HTTP 200 from an older master as device confirmation', async () => {
    renderClassic({}, { configurationId: undefined });
    edit('2.8', input());
    await advance();
    await advance(2000);
    expect(input().value).toBe('2.2');
    expect(alertText()).toBe('Запись не подтверждена');
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('only shows the short reason for the affected screen and parameter', async () => {
    reject({
      status: 'PARSING_ERROR',
      originalStatus: 409,
      data: 'Выполняется настройка контроллера',
    });
    const screens = [
      { gamma: 2, rgbv },
      { gamma: 2.2, rgbv },
    ] as Screen[];
    renderClassic({}, { screens });
    const other = container.querySelector<HTMLInputElement>('input[type="number"][name="1"]')!;
    edit('3.1', other);
    await advance();
    expect(write).toHaveBeenCalledExactlyOnceWith({ path, screen: 1, name: 'gamma', value: 3.1 });
    const alert = other.closest('tr')?.nextElementSibling?.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe('Идёт настройка');
    expect(input().value).toBe('2');
    expect(other.value).toBe('2.2');
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    renderClassic({}, { path: '/COM4', screens });
    expect(alertText()).toBeUndefined();
  });

  it('does not replay an edit when a cleared parameter becomes available again', async () => {
    renderClassic();
    edit('180', input('red'));
    renderClassic({ rgbv: null });
    await advance();
    renderClassic();
    await advance();
    expect(input('red').value).toBe('50');
    expect(write).not.toHaveBeenCalled();
  });

  it('waits for the previous acknowledgement and combines the next edit with the new reading', async () => {
    const first = Promise.withResolvers<void>();
    write.mockReturnValueOnce({ unwrap: () => first.promise });
    renderClassic();
    edit('130', input('red'));
    await advance();
    edit('0', input('green'));
    await advance();
    renderClassic({ rgbv: { ...rgbv, red: 130 } });
    expect(input('green').value).toBe('0');
    expect(write).toHaveBeenCalledTimes(1);
    await act(() => {
      first.resolve();
      return first.promise;
    });
    await advance(1);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith({
      path,
      screen: 0,
      name: 'rgbv',
      value: { ...rgbv, red: 130, green: 0 },
    });
  });

  it('drops unsent edits and ignores a late failure after reconnecting', async () => {
    const first = Promise.withResolvers<void>();
    write.mockReturnValueOnce({ unwrap: () => first.promise });
    renderClassic();
    edit('2.8', input());
    await advance();
    edit('200', input('red'));
    renderClassic({}, { connected: false });
    renderClassic({ gamma: 1.6 }, { configurationId: 'new' });
    await act(() => {
      first.reject({ status: 'FETCH_ERROR' });
      return Promise.resolve();
    });
    await advance(2000);
    expect(write).toHaveBeenCalledTimes(1);
    expect(input().value).toBe('1.6');
    expect(input('red').value).toBe('50');
    expect(alertText()).toBeUndefined();
  });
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
