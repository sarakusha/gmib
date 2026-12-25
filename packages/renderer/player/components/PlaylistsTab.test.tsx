import { act, type PropsWithChildren } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PlaylistsTab from './PlaylistsTab';
import { updatePlaylist } from '../api/playlists';

const state = vi.hoisted(() => ({
  version: '5.7.7',
  remote: true,
  hasPlayer: true,
  hasPlaylists: true,
  query: vi.fn(),
  playlist: { id: 1, name: 'Программа', flags: 0, items: [{ id: 'a', md5: 'a' }] },
}));
vi.mock('/@common/remote', () => ({
  get version() {
    return state.version;
  },
  get isRemoteSession() {
    return state.remote;
  },
}));
vi.mock('../store', () => ({ useDispatch: () => vi.fn(), useSelector: () => 1 }));
vi.mock('../store/selectors', () => ({ selectCurrentPlaylist: vi.fn() }));
vi.mock('../api/player', () => ({
  usePlayer: () => ({ player: state.hasPlayer ? { id: 1 } : undefined }),
}));
vi.mock('../api/playback', () => ({
  useGetPlaylistTimingStatisticsQuery: (...args: unknown[]) => {
    state.query(...args);
    return {};
  },
}));
vi.mock('../api/media', () => ({
  useGetMediaQuery: () => ({ data: { entities: { a: { md5: 'a', duration: 60 } } } }),
  selectMediaById: () => undefined,
}));
vi.mock('../api/playlists', () => ({
  useGetPlaylists: () => ({ data: state.hasPlaylists ? [state.playlist] : [] }),
  useGetPlaylistById: () => ({ data: state.hasPlaylists ? state.playlist : undefined }),
  useRemoveMediaMutation: () => [vi.fn()],
  moveItem: vi.fn(),
  updatePlaylist: vi.fn(),
}));
vi.mock('../playback/usePlaybackIssues', () => ({
  usePlaybackIssues: () => ({ issues: [] }),
  useRetryPlayback: () => vi.fn(),
}));
vi.mock('react-resize-detector', () => {
  const ref = { current: null };
  return { useResizeDetector: () => ({ ref, width: 400 }) };
});
vi.mock('../../common/FixedHeadLayout', () => ({
  default: ({ children }: PropsWithChildren) => <div>{children}</div>,
}));
vi.mock('./Player', () => ({ default: () => null }));
vi.mock('./CurrentPlaylist', () => ({ default: () => null }));
vi.mock('./PlaylistsToolbar', () => ({ default: () => null }));
vi.mock('./MediaItem', () => ({ default: () => null }));

it('records a typed name immediately without copying stale items from the form', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    act(() => root.render(<PlaylistsTab />));
    const input = container.querySelector<HTMLInputElement>('input[name="name"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        'Утро',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(updatePlaylist).toHaveBeenCalledExactlyOnceWith(1, expect.any(Function));
    const [, change] = vi.mocked(updatePlaylist).mock.calls[0];
    const latest = { ...state.playlist, items: [] };
    expect(typeof change === 'function' && change(latest)).toEqual({ ...latest, name: 'Утро' });
  } finally {
    act(() => root.unmount());
  }
});

describe('playlist timing UI compatibility', () => {
  beforeEach(() => {
    state.remote = true;
    state.hasPlayer = true;
    state.hasPlaylists = true;
    state.query.mockClear();
  });

  it.each([
    ['5.7.7', false],
    ['5.7.8', true],
    ['5.8.0', true],
    ['', true],
  ])('keeps nominal duration and skips unsupported timing queries on %s', (version, supported) => {
    state.version = version;
    const html = renderToStaticMarkup(<PlaylistsTab />);
    expect(html).toContain('0:01:00.0');
    expect(html).toContain('Название');
    expect(state.query).toHaveBeenCalledOnce();
    expect(state.query.mock.calls[0][1]).toMatchObject({
      skip: !supported,
      pollingInterval: 60_000,
    });
  });

  it('uses timing statistics locally regardless of published version', () => {
    state.version = '5.7.7';
    state.remote = false;
    renderToStaticMarkup(<PlaylistsTab />);
    expect(state.query.mock.calls[0][1]).toMatchObject({ skip: false });
  });

  it.each(['hasPlayer', 'hasPlaylists'] as const)('skips requests without %s', key => {
    state.version = '5.7.8';
    state[key] = false;
    renderToStaticMarkup(<PlaylistsTab />);
    expect(state.query.mock.calls[0][1]).toMatchObject({ skip: true });
  });
});
