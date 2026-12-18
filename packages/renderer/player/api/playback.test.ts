import { configureStore } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PlaybackIssue, PlaybackStatusSnapshot } from '/@common/playback';

const status: PlaybackStatusSnapshot = { issues: [] };

const jsonResponse = (data: unknown) =>
  new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });

const loadStatus = async (search = '') => {
  window.history.replaceState({}, '', `/${search}`);
  vi.resetModules();
  Object.defineProperty(window, 'identify', {
    configurable: true,
    value: {
      generateSignature: vi.fn().mockResolvedValue(undefined),
      getIdentifier: vi.fn().mockReturnValue('test-id'),
      getSecret: vi.fn().mockReturnValue('test-secret'),
    },
  });
  const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(status));
  vi.stubGlobal('fetch', fetchMock);

  const { default: playbackApi } = await import('./playback');
  const store = configureStore({
    reducer: { [playbackApi.reducerPath]: playbackApi.reducer },
    middleware: getDefault => getDefault().concat(playbackApi.middleware),
    enhancers: getDefault => getDefault({ autoBatch: { type: 'tick' } }),
  });
  const result = await store.dispatch(playbackApi.endpoints.getPlaybackStatus.initiate()).unwrap();
  const request = fetchMock.mock.calls[0]?.[0] as Request;
  return { playbackApi, request, result, store };
};

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

describe('playback status transport', () => {
  it('retrieves the initial local snapshot over HTTP', async () => {
    const { request, result } = await loadStatus();

    expect(request.url).toBe('http://localhost:9002/api/playback/status');
    expect(result).toEqual(status);
  });

  it('retrieves the initial remote snapshot over the signed HTTP path', async () => {
    const { request, result } = await loadStatus('?host=remote.example&port=9001');

    expect(request.url).toBe('http://remote.example:9002/api/playback/status');
    expect(result).toEqual(status);
  });

  it('keeps the live socket status in the query cache for later subscribers', async () => {
    const { playbackApi, store } = await loadStatus();
    const active: PlaybackIssue = {
      event: 'quarantined',
      playerId: 1,
      mediaId: 'media-1',
      attempt: 3,
      playbackId: 'playback-1',
      timestamp: '2026-09-18T10:00:00.000Z',
      error: 'Decoder failed',
    };
    const { applyPlaybackStatusMessage } = await import('./updatePlayer');

    expect(
      applyPlaybackStatusMessage(store.dispatch, 'playback:status', [0, { issues: [active] }]),
    ).toBe(true);
    await vi.waitFor(() => {
      expect(playbackApi.endpoints.getPlaybackStatus.select()(store.getState()).data).toEqual({
        issues: [active],
      });
    });
  });

  it('leaves the visible issue intact when retry transport fails', async () => {
    window.history.replaceState({}, '', '/');
    vi.resetModules();
    Object.defineProperty(window, 'identify', {
      configurable: true,
      value: {
        generateSignature: vi.fn().mockResolvedValue(undefined),
        getIdentifier: vi.fn().mockReturnValue('test-id'),
        getSecret: vi.fn().mockReturnValue('test-secret'),
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'offline' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    const { default: playbackApi } = await import('./playback');
    const { getPlaybackSnapshot, setPlaybackStatus } = await import('../playback/playbackStore');
    const store = configureStore({
      reducer: { [playbackApi.reducerPath]: playbackApi.reducer },
      middleware: getDefault => getDefault().concat(playbackApi.middleware),
      enhancers: getDefault => getDefault({ autoBatch: { type: 'tick' } }),
    });
    const active: PlaybackIssue = {
      event: 'quarantined',
      playerId: 1,
      mediaId: 'media-1',
      attempt: 3,
      playbackId: 'playback-1',
      timestamp: '2026-09-18T10:00:00.000Z',
      error: 'Decoder failed',
    };
    setPlaybackStatus({ issues: [active] });

    await expect(
      store.dispatch(playbackApi.endpoints.retryPlayback.initiate(active.mediaId)).unwrap(),
    ).rejects.toMatchObject({ status: 503 });
    expect(getPlaybackSnapshot().issues).toEqual([active]);
  });
});

describe('SQLite playback statistics transport compatibility', () => {
  it.each([
    ['?host=remote.example&version=5.6.3', false],
    ['?host=remote.example&version=5.6.4', false],
    ['?host=remote.example&version=5.6.5', true],
    ['?host=remote.example&version=5.7.0', true],
    ['?host=remote.example', true],
    ['?version=5.6.4', true],
  ])('gates statistics and history requests for %s', async (search, supported) => {
    const { playbackApi, store } = await loadStatus(search);
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockClear();
    const summary = { playerId: 1, rows: [] };
    const page = { entries: [], total: 0, offset: 0, limit: 50 };
    fetchMock.mockImplementation(input => {
      const url = new URL((input as Request).url);
      return Promise.resolve(jsonResponse(url.pathname.endsWith('/history') ? page : summary));
    });

    const statistics = store.dispatch(
      playbackApi.endpoints.getPlaybackStatistics.initiate({ playerId: 1 }),
    );
    const history = store.dispatch(
      playbackApi.endpoints.getPlaybackHistory.initiate({ playerId: 1, mediaId: 'clip' }),
    );
    const results = await Promise.all([statistics, history]);

    expect(fetchMock).toHaveBeenCalledTimes(supported ? 2 : 0);
    if (supported) {
      expect(results.map(result => result.data)).toEqual([summary, page]);
      const requests = fetchMock.mock.calls.map(call => (call[0] as Request).url);
      expect(requests.some(url => url.includes('/api/playback/statistics?playerId=1'))).toBe(true);
      expect(
        requests.some(url =>
          url.includes('/api/playback/statistics/history?playerId=1&mediaId=clip'),
        ),
      ).toBe(true);
    } else {
      results.forEach(result => expect(result.error).toMatchObject({ status: 404 }));
    }
    statistics.unsubscribe();
    history.unsubscribe();
    store.dispatch(playbackApi.util.resetApiState());
  });

  it('retains a missing-endpoint fallback when the host version is unknown', async () => {
    const { playbackApi, store } = await loadStatus('?host=remote.example');
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ message: 'Not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const statistics = store.dispatch(
      playbackApi.endpoints.getPlaybackStatistics.initiate({ playerId: 1 }),
    );
    await expect(statistics.unwrap()).rejects.toMatchObject({ status: 404 });
    statistics.unsubscribe();
    store.dispatch(playbackApi.util.resetApiState());
  });
});

describe('playlist timing statistics transport compatibility', () => {
  it.each([
    ['?host=remote.example&version=5.7.7', false],
    ['?host=remote.example&version=5.7.8', true],
    ['?host=remote.example&version=5.8.0', true],
    ['?host=remote.example', true],
    ['?version=5.7.7', true],
  ])('gates timing requests for %s', async (search, supported) => {
    const { playbackApi, store } = await loadStatus(search);
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockClear();
    const timings = { playerId: 1, samples: [] };
    fetchMock.mockResolvedValueOnce(jsonResponse(timings));
    const request = store.dispatch(playbackApi.endpoints.getPlaylistTimingStatistics.initiate(1));
    const result = await request;
    expect(fetchMock).toHaveBeenCalledTimes(supported ? 1 : 0);
    if (supported) {
      expect(result.data).toEqual(timings);
      expect((fetchMock.mock.calls[0][0] as Request).url).toContain(
        '/api/playback/playlist-timing?playerId=1',
      );
    } else {
      expect(result.error).toMatchObject({ status: 404 });
    }
    request.unsubscribe();
    store.dispatch(playbackApi.util.resetApiState());
  });

  it('falls back to nominal duration when an unknown host has no endpoint', async () => {
    const { playbackApi, store } = await loadStatus('?host=remote.example');
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ message: 'Not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const request = store.dispatch(playbackApi.endpoints.getPlaylistTimingStatistics.initiate(1));
    await expect(request.unwrap()).resolves.toEqual({ playerId: 1, samples: [] });
    request.unsubscribe();
    store.dispatch(playbackApi.util.resetApiState());
  });
});
