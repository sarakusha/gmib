import { configureStore } from '@reduxjs/toolkit';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { expect, it, vi } from 'vitest';

import playerApi from '../api/player';
import playlistApi from '../api/playlists';
import PlayerSettings from './PlayerSettings';

const transport = vi.hoisted(() => vi.fn());
vi.mock('../../common/authBaseQuery', () => ({ default: transport }));
vi.mock('../store', async () => ({ useDispatch: (await import('react-redux')).useDispatch }));
vi.mock('../../common/displays', () => ({ useDisplays: () => ({}) }));
vi.mock('../api/mapping', () => ({
  useDeleteMappingMutation: () => [vi.fn()],
  usePlayerMappings: () => ({}),
}));
vi.mock('../hooks/usePlayerMappingDialog', () => ({ default: () => vi.fn() }));

it('keeps new input during form debounce and displays the final saved name without resubmitting', async () => {
  vi.useFakeTimers();
  const store = configureStore({
    reducer: { playerApi: playerApi.reducer, playlistApi: playlistApi.reducer },
    middleware: getDefault => getDefault().concat(playerApi.middleware, playlistApi.middleware),
  });
  const first = Promise.withResolvers<unknown>();
  transport
    .mockResolvedValueOnce({ data: [{ id: 1, name: 'Зал' }] })
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ data: { id: 1, name: 'Вход-1' } });
  const container = document.createElement('div');
  const root = createRoot(container);
  const tick = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };
  try {
    await store.dispatch(playerApi.endpoints.getPlayers.initiate()).unwrap();
    act(() => {
      root.render(
        <Provider store={store}>
          <PlayerSettings id={1} />
        </Provider>,
      );
    });
    const input = container.querySelector<HTMLInputElement>('input[name="name"]')!;
    const type = (value: string) => {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    type('Экран');
    await tick(450);
    expect(transport.mock.calls[1][0]).toMatchObject({ body: { name: 'Экран' } });
    type('Вход');
    first.resolve({ data: { id: 1, name: 'Экран-1' } });
    await tick(50);
    expect(input.value).toBe('Вход');
    await tick(450);
    expect(transport.mock.calls[2][0]).toMatchObject({ body: { name: 'Вход' } });
    await tick(1000);
    expect(input.value).toBe('Вход-1');
    expect(transport).toHaveBeenCalledTimes(3);
  } finally {
    act(() => root.unmount());
    store.dispatch(playerApi.util.resetApiState());
    store.dispatch(playlistApi.util.resetApiState());
    vi.useRealTimers();
  }
});
