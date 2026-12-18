import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import PlayerMappingDialog from './PlayerMappingDialog';

const state = vi.hoisted(() => ({
  version: undefined as string | undefined,
  remote: true,
  kiosk: true,
  update: vi.fn(),
}));
vi.mock('/@common/remote', () => ({
  get version() {
    return state.version;
  },
  get isRemoteSession() {
    return state.remote;
  },
  get kioskMode() {
    return state.kiosk;
  },
}));
vi.mock('../../common/displays', () => ({ useDisplays: () => ({ displays: [] }) }));
vi.mock('../api/player', () => ({ usePlayer: () => ({ player: { name: 'Плеер' } }) }));
vi.mock('../api/mapping', () => ({
  useCreateMappingMutation: () => [vi.fn()],
  useUpdateMappingMutation: () => [state.update],
  usePlayerMapping: () => ({
    mapping: {
      id: 2,
      name: 'Экран',
      player: 1,
      display: 0,
      left: 0,
      top: 32,
      width: 1280,
      height: 426,
      kiosk: false,
      transparent: false,
      alwaysOnTop: true,
    },
  }),
}));

describe('kiosk output settings', () => {
  it.each([
    [true, '5.8.3', true, false],
    [true, '5.8.4', true, true],
    [true, '5.9.0', true, true],
    [true, '5.8.4', false, false],
    [true, undefined, true, false],
    [false, undefined, true, true],
    [false, undefined, false, false],
  ] as const)(
    'remote=%s, version=%s, kiosk=%s presents effective flags without changing stored flags',
    async (remote, version, kiosk, locked) => {
      Object.assign(state, { remote, version, kiosk });
      state.update.mockReset();
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      try {
        act(() => root.render(<PlayerMappingDialog open playerId={1} id={2} onClose={vi.fn()} />));
        const form = document.querySelector<HTMLFormElement>('#playerMappingForm')!;
        for (const name of ['kiosk', 'transparent']) {
          const input = form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
          expect(input.checked).toBe(locked);
          expect(input.disabled).toBe(locked);
        }
        await act(async () => {
          form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          await vi.waitFor(() => expect(state.update).toHaveBeenCalledOnce());
        });
        expect(state.update).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            id: 2,
            kiosk: false,
            transparent: false,
            top: 32,
            width: 1280,
            height: 426,
          }),
        );
      } finally {
        act(() => root.unmount());
        container.remove();
      }
    },
  );
});
