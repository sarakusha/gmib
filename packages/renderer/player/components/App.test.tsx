import React, { act } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const command = vi.fn();

vi.mock('./Main', async () => {
  const { usePlayer } = await import('../api/player');
  const { useGetMediaQuery } = await import('../api/media');
  return {
    default: function Main() {
      const { player } = usePlayer(3);
      useGetMediaQuery();
      return (
        <>
          <input defaultValue="draft" />
          <button onClick={command}>{player?.name}</button>
          {createPortal(<button id="dialog" onClick={command} />, document.body)}
        </>
      );
    },
  };
});

const sockets: FakeSocket[] = [];
class FakeSocket {
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: MessageEvent<string>) => void;
  send = vi.fn();
  close = vi.fn();

  constructor() {
    sockets.push(this);
  }
}

const handlers = new Map<MediaSessionAction, MediaSessionActionHandler>();
const requests: string[] = [];
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let playing = true;

const mount = async (search: string) => {
  window.history.replaceState({}, '', '/?source_id=3' + search);
  const { default: store } = await import('../store');
  const { setupMediaSessionActionHandlers } = await import('../store/currentThunk');
  setupMediaSessionActionHandlers(store.dispatch, store.getState);
  const { default: App } = await import('./App');
  act(() => {
    root.render(
      <Provider store={store}>
        <App />
      </Provider>,
    );
  });
  return store;
};

const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  sockets.length = 0;
  handlers.clear();
  requests.length = 0;
  command.mockClear();
  playing = true;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('identify', {
    getSecret: () => '',
    generateSignature: () => Promise.resolve('signature'),
    getIdentifier: () => 'id',
  });
  Object.defineProperty(navigator, 'mediaSession', {
    configurable: true,
    value: { setActionHandler: handlers.set.bind(handlers), setPositionState: vi.fn() },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((arg: Request | string, init?: RequestInit) => {
      const req = typeof arg === 'string' ? new Request(arg, init) : arg;
      const { pathname } = new URL(req.url);
      requests.push(req.method + ' ' + pathname);
      const data =
        pathname === '/api/player'
          ? [{ id: 3, name: playing ? 'First' : 'Updated', autoPlay: playing }]
          : [];
      return Promise.resolve(Response.json(data));
    }),
  );
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  window.dispatchEvent(new Event('pagehide'));
  container.remove();
  Reflect.deleteProperty(navigator, 'mediaSession');
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.history.replaceState({}, '', '/');
});

describe('player connection feedback', () => {
  it('blocks stale controls, keeps drafts and restores subscriptions without replaying commands', async () => {
    const store = await mount('&host=remote.example&version=5.8.4');
    expect(container.textContent).toContain('Подключаемся');
    act(() => sockets[0].onopen?.());
    await tick(500);
    expect(sockets[0].send).toHaveBeenCalledWith('{"sourceId":3}');
    expect(container.querySelector('button')?.textContent).toBe('First');
    expect(store.getState().current.playbackState).toBe('playing');
    const input = container.querySelector('input')!;
    input.value = 'unsaved';
    act(() => sockets[0].onclose?.());
    expect(container.textContent).toContain('Связь нестабильна');
    expect(input.closest('[inert]')).not.toBeNull();
    act(() => {
      container.querySelector('button')?.click();
      document.getElementById('dialog')?.click();
      handlers.get('stop')?.({ action: 'stop' });
    });
    expect(command).not.toHaveBeenCalled();
    await tick(3000);
    expect(container.textContent).toContain('Связь прервалась');
    expect(container.querySelector('[role=progressbar]')).not.toBeNull();
    playing = false;
    act(() => sockets[1].onopen?.());
    await tick(1000);
    expect(input.closest('[inert]')).toBeNull();
    expect(container.querySelector('input')?.value).toBe('unsaved');
    expect(container.querySelector('button')?.textContent).toBe('Updated');
    expect(store.getState().current.playbackState).toBe('none');
    expect(requests.sort()).toEqual([
      'GET /api/media',
      'GET /api/media',
      'GET /api/player',
      'GET /api/player',
    ]);
    act(() =>
      sockets[1].onmessage?.(
        new MessageEvent('message', {
          data: JSON.stringify({ event: 'setPlaybackState', data: [3, 'paused'] }),
        }),
      ),
    );
    expect(store.getState().current.playbackState).toBe('paused');
    document.getElementById('dialog')?.click();
    expect(command).toHaveBeenCalledOnce();
  });

  it('recovers during the grace period on an older host and keeps live state ahead of the snapshot', async () => {
    const store = await mount('&host=remote.example&version=5.6.1');
    act(() => sockets[0].onopen?.());
    await tick(500);
    act(() => sockets[0].onclose?.());
    await tick(1000);
    act(() => {
      sockets[1].onopen?.();
      sockets[1].onmessage?.(
        new MessageEvent('message', {
          data: JSON.stringify({ event: 'setPlaybackState', data: [3, 'paused'] }),
        }),
      );
    });
    await tick(4100);
    expect(container.textContent).not.toContain('Связь нестабильна');
    expect(container.querySelector('[inert]')).toBeNull();
    expect(store.getState().current.playbackState).toBe('paused');
    expect(requests.every(req => req === 'GET /api/player' || req === 'GET /api/media')).toBe(true);
    await tick(1000);
    expect(requests.at(-1)).toBe('GET /api/identifier');
    expect(sockets).toHaveLength(2);
  });

  it('discards a hung read and waits for a successful snapshot before unlocking controls', async () => {
    const store = await mount('&host=remote.example');
    act(() => sockets[0].onopen?.());
    await tick(500);
    const old = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockReturnValueOnce(old.promise);
    act(() =>
      sockets[0].onmessage?.(
        new MessageEvent('message', {
          data: JSON.stringify({ event: 'player', data: [3] }),
        }),
      ),
    );
    await tick(100);
    const request = vi.mocked(fetch).mock.calls.at(-1)?.[0] as Request;
    expect(request.url).toMatch(/\/api\/player$/);
    act(() => sockets[0].onclose?.());
    await tick(1000);
    expect(request.signal.aborted).toBe(true);
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
    act(() => sockets[1].onopen?.());
    await tick(2000);
    expect(store.getState().current.remoteConnected).toBe(false);
    expect(container.querySelector('[inert]')).not.toBeNull();
    playing = false;
    act(() => sockets[2].onopen?.());
    await tick(500);
    old.resolve(Response.json([{ id: 3, name: 'Stale', autoPlay: true }]));
    await tick(500);
    expect(store.getState().current.remoteConnected).toBe(true);
    expect(container.querySelector('button')?.textContent).toBe('Updated');
    expect(store.getState().current.playbackState).toBe('none');
  });

  it('leaves local controls available and does not probe the host', async () => {
    playing = false;
    await mount('');
    act(() => sockets[0].onopen?.());
    await tick(15000);
    expect(container.querySelector('[role=status],[inert]')).toBeNull();
    expect(requests).not.toContain('GET /api/identifier');
    container.querySelector('button')?.click();
    expect(command).toHaveBeenCalledOnce();
  });
});
