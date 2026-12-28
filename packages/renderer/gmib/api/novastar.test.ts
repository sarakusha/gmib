import { configureStore, type Middleware } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NovastarSelector } from '/@common/helpers';

const transport = vi.hoisted(() => ({
  baseQuery: vi.fn(),
  open: undefined as (() => void) | undefined,
  message: undefined as ((event: MessageEvent<string>) => void) | undefined,
}));

vi.mock('../../common/authBaseQuery', () => ({ default: transport.baseQuery }));
vi.mock('../../common/eventConnection', () => ({
  connectEvents: vi.fn((_url, options: { onOpen: () => void }) => {
    transport.open = options.onOpen;
    transport.message = options.onMessage;
    return vi.fn();
  }),
}));
vi.mock('./scheduler', () => ({ default: { util: { invalidateTags: vi.fn() } } }));
vi.mock('./screens', () => ({
  default: { util: { invalidateTags: vi.fn(() => ({ type: 'screens/invalidateTags' })) } },
}));
vi.mock('../store/currentSlice', () => ({
  setBroadcastDetected: vi.fn(),
  setCurrentDevice: vi.fn(),
  setGmibDiscoveryBlocked: vi.fn(),
}));
vi.mock('../store/selectors', () => ({ selectCurrentDeviceId: vi.fn() }));
vi.mock('../store/sensorsSlice', () => ({ pushSensorValue: vi.fn() }));
const load = async (enabled = true, search = '', sessionVersion?: string) => {
  window.history.replaceState({}, '', `/${search}`);
  vi.resetModules();
  transport.baseQuery.mockReset();
  Object.defineProperty(window, 'initializeNovastar', {
    configurable: true,
    value: vi.fn().mockResolvedValue(enabled),
  });
  const { default: api, sse } = await import('./novastar');
  const { default: telemetrySlice } = await import('../store/telemetrySlice');
  const requests: boolean[] = [];
  const recordRequests: Middleware = () => next => action => {
    const candidate = action as {
      type: string;
      meta?: { arg?: { subscribe?: boolean } };
    };
    if (candidate.type === `${api.reducerPath}/executeQuery/pending`) {
      requests.push(candidate.meta?.arg?.subscribe ?? false);
    }
    return next(action);
  };
  const store = configureStore({
    reducer: {
      [api.reducerPath]: api.reducer,
      telemetry: telemetrySlice.reducer,
      config: () => ({ version: sessionVersion }),
    },
    middleware: getDefault => getDefault().concat(recordRequests, api.middleware, sse),
    // Finish API notifications before happy-dom tears down the animation frame globals.
    enhancers: getDefault => getDefault({ autoBatch: { type: 'tick' } }),
  });
  return { api, store, requests };
};

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  vi.clearAllMocks();
  window.history.replaceState({}, '', '/');
});

it.each([
  ['', undefined, true],
  ['?host=remote', undefined, false],
  ['?host=remote&version=5.8.5', undefined, false],
  ['?host=remote&version=5.9.0', undefined, true],
  ['?host=remote&version=5.9.1', undefined, true],
  ['?host=remote&version=5.9.0', '5.8.5', false],
] as const)(
  'sends the model selector only to capable hosts (%s, %s)',
  async (search, version, supported) => {
    const { api, store } = await load(true, search, version);
    const path = 'taurus:serial';
    const selectors = [NovastarSelector.Voltage, NovastarSelector.Model];
    const start = api.endpoints.startTelemetry;
    transport.baseQuery.mockResolvedValue({ data: undefined });
    await store.dispatch(start.initiate({ path, selectors })).unwrap();
    expect(transport.baseQuery.mock.calls[0][0].body).toEqual({
      path,
      selectors: supported ? selectors : [NovastarSelector.Voltage],
      ...(supported && { progress: true }),
    });
    if (!supported) {
      await expect(
        store.dispatch(start.initiate({ path, selectors: [NovastarSelector.Model] })).unwrap(),
      ).rejects.toMatchObject({ status: 404 });
      expect(transport.baseQuery).toHaveBeenCalledOnce();
    }
    store.dispatch(api.util.resetApiState());
  },
);

describe('NovaStar local USB and network master', () => {
  const local = { path: '/COM4', isSerial: true, connected: true };
  const remote = { path: 'taurus:123', taurus: { address: '192.168.0.10' } };
  const partial = (status = 'auth') => ({
    data: [local],
    meta: {
      response: new Response(null, {
        headers: {
          'x-from': '192.168.23.24:9002',
          'x-novastar-status': status,
        },
      }),
    },
  });

  it.each([
    ['', undefined, true],
    ['?host=rk&version=5.8.1', undefined, false],
    ['?host=rk&version=5.8.2', undefined, true],
    ['?host=rk&version=5.9.0', undefined, true],
    ['?host=rk&version=5.8.2', '5.8.1', false],
    ['?host=rk', undefined, true],
  ] as const)(
    'keeps USB usable and gates the master sign-in hint (%s, %s)',
    async (search, version, supported) => {
      const { api, store } = await load(true, search, version);
      transport.baseQuery.mockResolvedValueOnce(partial());
      const list = await store.dispatch(api.endpoints.getNovastars.initiate()).unwrap();
      expect(list.ids).toEqual(['/COM4']);
      expect(list.masterIssue).toEqual(
        supported ? { kind: 'auth', address: '192.168.23.24:9002' } : undefined,
      );
      expect(transport.baseQuery).toHaveBeenCalledOnce();
      store.dispatch(api.util.resetApiState());
    },
  );

  const authorized = (address = '192.168.23.24:9002') => ({
    data: [local],
    meta: { response: new Response(null, { headers: { 'x-from': address } }) },
  });
  const event = (event: string, ...data: unknown[]) =>
    new MessageEvent('message', { data: JSON.stringify({ event, data }) });

  it.each([
    '',
    '?host=rk',
    '?host=rk&version=5.7.0',
    '?host=rk&version=5.8.5',
    '?host=rk&version=5.9.0',
  ])('keeps the existing Classic wire format and waits for screen events (%s)', async search => {
    const { api, store } = await load(true, search);
    const path = '192.0.2.1:5200';
    const snapshot = () =>
      api.endpoints.getNovastars.select()(store.getState()).data?.entities[path]?.screens;
    transport.baseQuery.mockResolvedValueOnce({
      data: [
        {
          path,
          screens: [
            { gamma: 2, mode: 0 },
            { gamma: 1.8, mode: 0 },
          ],
        },
      ],
    });
    await store.dispatch(api.endpoints.getNovastars.initiate()).unwrap();

    const request = { name: 'gamma', path, screen: 0, value: 2.5 } as const;
    transport.baseQuery.mockResolvedValueOnce({
      error: { status: 504, data: 'Нет ответа контроллера' },
    });
    await expect(
      store.dispatch(api.endpoints.updateScreens.initiate(request)).unwrap(),
    ).rejects.toMatchObject({ status: 504 });
    expect(transport.baseQuery.mock.calls[1][0]).toEqual({
      url: 'novastar/screens/gamma',
      method: 'PUT',
      body: { path, screen: 0, value: 2.5 },
      responseHandler: 'content-type',
    });
    expect(snapshot()?.[0].gamma).toBe(2);
    transport.baseQuery.mockResolvedValueOnce({ data: '' });
    await store.dispatch(api.endpoints.updateScreens.initiate(request)).unwrap();
    expect(snapshot()?.[0].gamma).toBe(2);
    transport.message?.(event('screen', { path, screen: 0 }, 'gamma', 2.5));
    await vi.waitFor(() => expect(snapshot()?.map(s => s.gamma)).toEqual([2.5, 1.8]));
    transport.message?.(event('screen', { path, screen: -1 }, 'mode', 2));
    await vi.waitFor(() => expect(snapshot()?.map(s => s.mode)).toEqual([2, 2]));
    expect(transport.baseQuery).toHaveBeenCalledTimes(3);
    store.dispatch(api.util.resetApiState());
  });

  it.each([false, true])(
    'refreshes access after login with network devices present: %s',
    async hasDevices => {
      const { api, store, requests } = await load();
      transport.baseQuery
        .mockResolvedValueOnce(partial())
        .mockResolvedValueOnce({ ...authorized(), data: hasDevices ? [local, remote] : [local] });
      await store.dispatch(api.endpoints.getNovastars.initiate()).unwrap();
      const snapshot = () => api.endpoints.getNovastars.select()(store.getState()).data;
      expect(snapshot()?.masterIssue?.kind).toBe('auth');
      transport.message?.(event('novastarSourceChanged'));
      await vi.waitFor(() => expect(snapshot()?.masterAddress).toBe('192.168.23.24:9002'));
      expect(snapshot()?.ids).toEqual(hasDevices ? ['/COM4', 'taurus:123'] : ['/COM4']);
      expect(snapshot()?.masterIssue).toBeUndefined();
      expect(transport.baseQuery.mock.calls[1][0]).toMatchObject({
        url: 'novastar',
        cache: 'no-store',
      });
      expect(requests).toEqual([true, false]);
      store.dispatch(api.util.resetApiState());
    },
  );

  it.each([
    ['', 'local'],
    ['?host=rk&version=5.8.1', undefined],
    ['?host=rk&version=5.8.2', 'local'],
    ['?host=rk&version=5.9.0', 'local'],
  ])(
    'identifies an elected local master without a second socket (%s)',
    async (search, expected) => {
      const { api, store } = await load(true, search);
      const { connectEvents } = await import('../../common/eventConnection');
      transport.baseQuery.mockResolvedValue({
        data: [local, remote],
        meta: { response: new Response(null, { headers: { 'x-novastar-status': 'master' } }) },
      });
      const list = await store.dispatch(api.endpoints.getNovastars.initiate()).unwrap();
      expect(list.masterAddress).toBe(expected);
      expect(connectEvents).toHaveBeenCalledOnce();
      store.dispatch(api.util.resetApiState());
    },
  );

  it('moves the event socket to the new master IP even with an unchanged device list', async () => {
    const { api, store } = await load();
    const { connectEvents } = await import('../../common/eventConnection');
    const sockets = vi.mocked(connectEvents);
    transport.baseQuery
      .mockResolvedValueOnce(authorized())
      .mockResolvedValue(authorized('192.168.10.2:9002'));
    const list = store.dispatch(api.endpoints.getNovastars.initiate());
    await list.unwrap();
    const previous = sockets.mock.calls[1][1];
    await list.refetch().unwrap();
    expect(sockets.mock.results[1].value).toHaveBeenCalledOnce();
    expect(sockets.mock.calls[2][0]).toBe('ws://192.168.10.2:9002');
    previous.onMessage(event('add', { path: 'taurus:stale' }));
    sockets.mock.calls[2][1].onMessage(event('add', remote));
    const snapshot = () => api.endpoints.getNovastars.select()(store.getState()).data;
    await vi.waitFor(() => expect(snapshot()?.ids).toEqual([local.path, remote.path]));
    await list.refetch().unwrap();
    expect(sockets).toHaveBeenCalledTimes(3);
    store.dispatch(api.util.resetApiState());
  });

  it('follows late network discovery after sign-in and ignores unrelated events and stale masters', async () => {
    const { api, store } = await load();
    const { connectEvents } = await import('../../common/eventConnection');
    const sockets = vi.mocked(connectEvents);
    const localEvents = sockets.mock.calls[0][1];
    const snapshot = () => api.endpoints.getNovastars.select()(store.getState()).data;
    transport.baseQuery.mockResolvedValueOnce(partial()).mockResolvedValue(authorized());
    await store.dispatch(api.endpoints.getNovastars.initiate()).unwrap();
    expect(sockets).toHaveBeenCalledOnce();
    localEvents.onMessage(event('novastarSourceChanged'));
    await vi.waitFor(() => expect(sockets).toHaveBeenCalledTimes(2));
    expect(sockets.mock.calls[1][0]).toBe('ws://192.168.23.24:9002');
    const network = sockets.mock.calls[1][1];
    network.onOpen();
    await vi.waitFor(() => expect(transport.baseQuery).toHaveBeenCalledTimes(3));
    network.onMessage(event('add', remote));
    network.onMessage(event('change', remote.path, { connected: true }));
    network.onMessage(event('update', { path: '192.168.0.11:5200', connected: true }));
    network.onMessage(event('remove', '/COM4'));
    network.onMessage(event('add', { path: '192.168.23.24/COM5' }));
    network.onMessage(event('update', { path: '192.168.0.12:5200', isSerial: true }));
    network.onMessage(event('change', remote.path, { path: '/COM4' }));
    network.onMessage(event('novastarSourceChanged'));
    await vi.waitFor(() => expect(snapshot()?.entities[remote.path]?.connected).toBe(true));
    expect(snapshot()?.ids).toEqual(['/COM4', '192.168.0.11:5200', remote.path]);
    expect(sockets).toHaveBeenCalledTimes(2);
    expect(transport.baseQuery).toHaveBeenCalledTimes(3);
    expect(snapshot()?.masterAddress).toBe('192.168.23.24:9002');
    localEvents.onMessage(event('telemetry', local.path, 'started'));
    network.onMessage(event('telemetry', remote.path, 'started'));
    const telemetry = () => store.getState().telemetry.novastar.entities;
    expect(telemetry()[remote.path]?.isLoading).toBe(true);
    const layout = [
      { card: 0, port: 0 },
      { card: 1, port: 0 },
    ];
    network.onMessage(event('telemetry', remote.path, 'progress', { layout }));
    network.onMessage(event('telemetry', remote.path, 'progress', { current: '0/0/0' }));
    expect(telemetry()[remote.path]?.preview).toEqual({ layout, current: '0/0/0' });
    network.onMessage(event('cabinet', remote.path, { ...layout[0], temperature: 32 }));
    expect(telemetry()[remote.path]?.preview).toEqual({ layout });
    network.onMessage(event('telemetry', remote.path, 'finished'));
    network.onMessage(event('telemetry', remote.path, 'progress', { current: '0/0/1' }));
    expect(telemetry()[remote.path]).toMatchObject({
      isLoading: false,
      preview: { layout },
      telemetry: [{ card: 0, temperature: 32 }],
    });

    transport.baseQuery.mockResolvedValue(partial());
    network.onMessage(event('add', { path: 'taurus:stale' }));
    localEvents.onMessage(event('novastarSourceChanged'));
    expect(sockets.mock.results[1].value).toHaveBeenCalledOnce();
    expect(telemetry()[remote.path]).toBeUndefined();
    expect(telemetry()[local.path]?.isLoading).toBe(true);
    await vi.waitFor(() => expect(snapshot()?.masterIssue?.kind).toBe('auth'));
    network.onMessage(event('add', remote));
    localEvents.onMessage(event('add', { path: '/COM6', isSerial: true }));
    await vi.waitFor(() => expect(snapshot()?.ids).toEqual(['/COM4', '/COM6']));
    store.dispatch(api.util.resetApiState());
  });

  it.each([
    ['?host=rk&version=5.8.2', '192.168.23.24:9002'],
    ['', '192.168.23.24:9002@localhost'],
    ['', '192.168.23.24:70000'],
  ])('does not open a direct master socket from %s to %s', async (search, address) => {
    const { api, store } = await load(true, search);
    const { connectEvents } = await import('../../common/eventConnection');
    transport.baseQuery.mockResolvedValue(authorized(address));
    await store.dispatch(api.endpoints.getNovastars.initiate()).unwrap();
    expect(connectEvents).toHaveBeenCalledOnce();
    store.dispatch(api.util.resetApiState());
  });

  it('retains the real HTTP error for a direct denial or missing route', async () => {
    const { api, store } = await load(true, '?host=rk');
    for (const status of [401, 404]) {
      const error = { status, data: { identifier: 'rk' } };
      transport.baseQuery.mockResolvedValueOnce({ error });
      await expect(store.dispatch(api.endpoints.getNovastars.initiate()).unwrap()).rejects.toEqual(
        error,
      );
    }
    store.dispatch(api.util.resetApiState());
  });
});

describe('NovaStar event snapshot recovery', () => {
  it.each(['', '?host=remote&version=5.8.0'])('bounds both refresh requests (%s)', async search => {
    const { api, store } = await load(true, search);
    transport.baseQuery.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: [] });
    await store.dispatch(api.endpoints.discover.initiate()).unwrap();
    await store.dispatch(api.endpoints.getNovastars.initiate()).unwrap();
    expect(transport.baseQuery.mock.calls[0][0]).toMatchObject({
      url: 'novastar/discover',
      timeout: 20_000,
    });
    expect(transport.baseQuery.mock.calls[1][0]).toMatchObject({
      url: 'novastar',
      timeout: 20_000,
    });
    store.dispatch(api.util.resetApiState());
  });

  it.each([
    '',
    '?host=10.20.0.123&version=5.6.7',
    '?host=10.20.0.123&version=5.6.8',
    '?host=10.20.0.123&version=5.6.9',
    '?host=10.20.0.123',
  ])('replaces cached devices on reconnect without subscriptions (%s)', async search => {
    const { api, store, requests } = await load(true, search);
    transport.baseQuery.mockResolvedValueOnce({ data: [{ path: 'old-device' }] });
    await store.dispatch(api.endpoints.getNovastars.initiate()).unwrap();

    transport.baseQuery.mockResolvedValueOnce({ data: [{ path: 'MCTRL-300' }] });
    transport.open?.();
    await vi.waitFor(() => {
      expect(api.endpoints.getNovastars.select()(store.getState()).data?.ids).toEqual([
        'MCTRL-300',
      ]);
    });
    expect(requests).toEqual([true, false]);

    transport.baseQuery.mockResolvedValueOnce({ data: [] });
    transport.open?.();
    await vi.waitFor(() => {
      expect(api.endpoints.getNovastars.select()(store.getState()).data?.ids).toEqual([]);
    });
    expect(requests).toEqual([true, false, false]);
    store.dispatch(api.util.resetApiState());
  });

  it('reloads after a request started before reconnect finishes', async () => {
    const { api, store, requests } = await load();
    let finishOldRequest!: (value: { data: { path: string }[] }) => void;
    transport.baseQuery.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishOldRequest = resolve;
        }),
    );
    const oldRequest = store.dispatch(api.endpoints.getNovastars.initiate());
    transport.baseQuery.mockResolvedValueOnce({ data: [{ path: 'MCTRL-300' }] });
    transport.open?.();
    await Promise.resolve();
    expect(transport.baseQuery).toHaveBeenCalledTimes(1);
    finishOldRequest({ data: [{ path: 'stale-device' }] });
    await oldRequest;
    await vi.waitFor(() => {
      expect(api.endpoints.getNovastars.select()(store.getState()).data?.ids).toEqual([
        'MCTRL-300',
      ]);
    });
    expect(requests).toEqual([true, false]);
    store.dispatch(api.util.resetApiState());
  });

  it('does not request NovaStar data when the capability is disabled', async () => {
    const { api, store } = await load(false);
    transport.open?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(transport.baseQuery).not.toHaveBeenCalled();
    store.dispatch(api.util.resetApiState());
  });
});

describe('classic configuration transport', () => {
  it.each([
    ['', '5.8.0', true],
    ['?host=remote&version=5.8.1', '5.8.0', false],
    ['?host=remote', '5.8.1', true],
    ['?host=remote&version=5.9.0', undefined, true],
  ])(
    'gates all calibration stages for both connections at %s (%s)',
    async (search, version, supported) => {
      const { api, store } = await load(true, search, version);
      const { default: shared } = await import('./classicConfiguration');
      transport.baseQuery.mockResolvedValue({ data: { cards: [] } });
      for (const path of ['classic', 'taurus:123456']) {
        const session = {
          path,
          connectionId: 'session',
          expectedRevision: 'a'.repeat(64),
          targets: [{ sender: 0, port: 0, receivingCard: 0 }],
        };
        for (const stage of [
          { stage: 'check' },
          { stage: 'load', token: 'check' },
          { stage: 'save', token: 'load', confirmSave: true },
        ] as const) {
          const body = { ...session, ...stage };
          const result = store
            .dispatch(shared.endpoints.runCardCalibration.initiate(body))
            .unwrap();
          if (supported) {
            await result;
            expect(transport.baseQuery.mock.calls.at(-1)?.[0]).toMatchObject({
              url:
                path === 'classic'
                  ? 'novastar/configuration/calibration'
                  : 'novastar/configuration/taurus/calibration',
              body,
            });
          } else {
            await expect(result).rejects.toMatchObject({ status: 404 });
            expect(transport.baseQuery).not.toHaveBeenCalled();
          }
        }
      }
      store.dispatch(api.util.resetApiState());
    },
  );

  it.each([
    ['', '5.8.0', true],
    ['?host=remote&version=5.8.1', '5.8.0', false],
    ['?host=remote', '5.8.1', true],
    ['?host=remote&version=5.9.0', undefined, true],
  ])(
    'gates shared Taurus configuration using the actual host %s (%s)',
    async (search, version, supported) => {
      const { api, store } = await load(true, search, version);
      const { default: shared } = await import('./classicConfiguration');
      const device = { path: 'taurus:123456', connectionId: 'session' };
      const expectedRevision = 'a'.repeat(64);
      transport.baseQuery.mockResolvedValue({ data: { content: 'AA==' } });
      const results = [
        store.dispatch(shared.endpoints.getClassicConfiguration.initiate(device)).unwrap(),
        store
          .dispatch(
            shared.endpoints.exportClassicTopology.initiate({ ...device, expectedRevision }),
          )
          .unwrap(),
        store
          .dispatch(
            shared.endpoints.applyClassicCard.initiate({
              ...device,
              expectedRevision,
              targets: [{ sender: 0, port: 0, receivingCard: 0 }],
              file: { filename: 'test.rcfgx', content: 'AA==' },
              cabinetIndex: 0,
              persist: false,
            }),
          )
          .unwrap(),
      ];
      if (supported) {
        await Promise.all(results);
        expect(transport.baseQuery.mock.calls.map(([args]) => args.url)).toEqual([
          'novastar/configuration/taurus/read',
          'novastar/configuration/taurus/export-topology',
          'novastar/configuration/taurus/apply-card',
        ]);
      } else {
        await Promise.all(
          results.map(result => expect(result).rejects.toMatchObject({ status: 404 })),
        );
        expect(transport.baseQuery).not.toHaveBeenCalled();
      }
      store.dispatch(api.util.resetApiState());
    },
  );

  it.each([
    ['?host=remote&version=5.8.1', '5.8.0', false],
    ['?host=remote', '5.8.1', true],
    ['?host=remote&version=5.9.0', undefined, true],
    ['', '5.8.0', true],
  ])(
    'gates exports, deferred saves and Ethernet diagnostics on %s and session %s',
    async (search, sessionVersion, supported) => {
      const { api, store } = await load(true, search, sessionVersion);
      const { default: classic } = await import('./classicConfiguration');
      const address = { path: 'COM4', connectionId: 'current' };
      const request = { ...address, expectedRevision: 'a'.repeat(64) };
      const backup = { ...address, file: { filename: 'file.OSCFG', content: 'AA==' } };
      transport.baseQuery.mockResolvedValue({ data: { content: 'AA==' } });
      const results = [
        ...[address, { path: 'taurus:1234', connectionId: 'login' }].flatMap(device => [
          store.dispatch(classic.endpoints.diagnoseClassicEthernet.initiate(device)).unwrap(),
          store
            .dispatch(
              classic.endpoints.startClassicEthernet.initiate({
                ...device,
                expectedRevision: request.expectedRevision,
                confirmReset: true,
                targets: [{ sender: 0, port: 0, receivingCard: 0 }],
              }),
            )
            .unwrap(),
        ]),
        store.dispatch(classic.endpoints.inspectClassicCard.initiate(backup)).unwrap(),
        store
          .dispatch(
            classic.endpoints.applyClassicCard.initiate({
              ...backup,
              cabinetIndex: 0,
              targets: [{ sender: 0, port: 0, receivingCard: 0 }],
              persist: false,
            }),
          )
          .unwrap(),
        store.dispatch(classic.endpoints.exportClassicCards.initiate(request)).unwrap(),
        store.dispatch(classic.endpoints.exportClassicTopology.initiate(request)).unwrap(),
        store
          .dispatch(
            classic.endpoints.saveClassicCard.initiate({ ...address, saveToken: 'pending' }),
          )
          .unwrap(),
      ];
      if (supported) {
        await Promise.all(results);
        expect(transport.baseQuery.mock.calls.map(([args]) => args.url)).toEqual([
          'novastar/configuration/diagnose-ethernet',
          'novastar/configuration/start-ethernet',
          'novastar/configuration/diagnose-ethernet',
          'novastar/configuration/start-ethernet',
          'novastar/configuration/inspect-card',
          'novastar/configuration/apply-card',
          'novastar/configuration/export-cards',
          'novastar/configuration/export-topology',
          'novastar/configuration/save-card',
        ]);
      } else {
        await Promise.all(
          results.map(result => expect(result).rejects.toMatchObject({ status: 404 })),
        );
        expect(transport.baseQuery).not.toHaveBeenCalled();
      }
      store.dispatch(api.util.resetApiState());
    },
  );

  it.each([
    ['?host=remote&version=5.8.0', undefined, false],
    ['?host=remote&version=5.8.1', '5.8.0', false],
    ['?host=remote', '5.8.1', true],
    ['?host=remote&version=5.9.0', undefined, true],
    ['', '5.8.0', true],
  ])(
    'only sends guarded topology writes to capable hosts %s %s',
    async (search, sessionVersion, supported) => {
      const { api, store } = await load(true, search, sessionVersion);
      const { default: classic } = await import('./classicConfiguration');
      const request = {
        path: 'COM4',
        connectionId: 'connection',
        expectedRevision: 'b'.repeat(64),
      };
      const file = { filename: 'file.scr', content: 'AA==' };
      transport.baseQuery.mockResolvedValue({ data: { backupAvailable: true } });
      const apply = store
        .dispatch(classic.endpoints.applyClassicTopology.initiate({ ...request, file }))
        .unwrap();
      const restore = store
        .dispatch(classic.endpoints.restoreClassicTopology.initiate(request))
        .unwrap();
      if (supported) {
        await Promise.all([apply, restore]);
        expect(transport.baseQuery.mock.calls.map(([args]) => args.body)).toEqual([
          { ...request, file },
          request,
        ]);
      } else {
        await Promise.all(
          [apply, restore].map(result => expect(result).rejects.toMatchObject({ status: 409 })),
        );
        expect(transport.baseQuery).not.toHaveBeenCalled();
      }
      store.dispatch(api.util.resetApiState());
    },
  );

  it.each([
    ['?host=remote&version=5.8.0', undefined, false],
    ['?host=remote&version=5.8.1', '5.8.0', false],
    ['?host=remote&version=5.8.1', undefined, true],
    ['?host=remote', '5.9.0', true],
    ['', '5.8.0', true],
  ])('requires NCP preflight for %s and session %s', async (search, sessionVersion, supported) => {
    const { api, store } = await load(true, search, sessionVersion);
    const { default: classic } = await import('./classicConfiguration');
    const apply = (filename: string) =>
      store
        .dispatch(
          classic.endpoints.applyClassicCard.initiate({
            path: 'COM4',
            connectionId: 'connection',
            file: { filename, content: 'AA==' },
            targets: [{ sender: 0, port: 0, receivingCard: 0 }],
            persist: false,
            cabinetIndex: 0,
          }),
        )
        .unwrap();
    transport.baseQuery.mockResolvedValue({ data: { message: 'ok' } });
    if (supported) await expect(apply('file.NCP')).resolves.toEqual({ message: 'ok' });
    else {
      await expect(apply('file.NCP')).rejects.toMatchObject({ status: 409 });
      expect(transport.baseQuery).not.toHaveBeenCalled();
    }
    await expect(apply('file.rcfgx')).resolves.toEqual({ message: 'ok' });
    store.dispatch(api.util.resetApiState());
  });

  it.each([
    ['?host=remote&version=5.7.8', undefined, false],
    ['?host=remote&version=5.8.0', undefined, true],
    ['?host=remote&version=5.8.1', undefined, true],
    ['?host=remote', '5.7.8', false],
    ['?host=remote&version=5.8.0', '5.7.8', false],
    ['?host=remote', undefined, true],
    ['', '5.7.8', true],
  ])('checks configuration for %s and session %s', async (search, sessionVersion, supported) => {
    const { api, store } = await load(true, search, sessionVersion);
    const { default: classic } = await import('./classicConfiguration');
    const request = { path: '/dev/COM1', connectionId: 'session' };
    const response = { current: { screens: [], targets: [] }, backupAvailable: false };
    transport.baseQuery.mockResolvedValue({ data: response });
    const result = store
      .dispatch(classic.endpoints.getClassicConfiguration.initiate(request))
      .unwrap();
    if (supported) {
      await expect(result).resolves.toEqual(response);
      expect(transport.baseQuery).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'novastar/configuration/read', body: request }),
        expect.anything(),
        undefined,
      );
    } else {
      await expect(result).rejects.toMatchObject({ status: 404 });
      await expect(
        store
          .dispatch(
            classic.endpoints.restoreClassicTopology.initiate({
              ...request,
              expectedRevision: 'a'.repeat(64),
            }),
          )
          .unwrap(),
      ).rejects.toMatchObject({ status: 404 });
      expect(transport.baseQuery).not.toHaveBeenCalled();
    }
    store.dispatch(api.util.resetApiState());
  });
});

describe('NovaStar cabinet mapping', () => {
  it.each([
    ['', true],
    ['?host=remote&version=5.8.0', false],
    ['?host=remote&version=5.8.1', true],
    ['?host=remote&version=5.9.0', true],
  ])('gates Taurus mapping for %s', async (search, supported) => {
    const { api, store } = await load(true, search);
    const command = { path: 'taurus:1234', enabled: true, connectionId: 'login' };
    transport.baseQuery.mockResolvedValue({ data: undefined });
    const result = store.dispatch(api.endpoints.setMapping.initiate(command)).unwrap();
    if (supported) {
      await result;
      expect(transport.baseQuery.mock.calls[0][0]).toMatchObject({
        url: 'novastar/taurus/mapping',
        body: command,
      });
    } else {
      await expect(result).rejects.toMatchObject({ status: 404 });
      expect(transport.baseQuery).not.toHaveBeenCalled();
    }
    store.dispatch(api.util.resetApiState());
  });
  it('updates the device on success when a change event is missed', async () => {
    const { api, store } = await load();
    const device = {
      path: 'MCTRL-300',
      connected: true,
      isBusy: false,
      mappingEnabled: null,
    };
    transport.baseQuery.mockResolvedValueOnce({ data: [device] });
    await store.dispatch(api.endpoints.getNovastars.initiate()).unwrap();

    transport.baseQuery.mockResolvedValueOnce({ data: '' });
    const command = { path: device.path, enabled: true };
    await store.dispatch(api.endpoints.setMapping.initiate(command)).unwrap();
    expect(
      api.endpoints.getNovastars.select()(store.getState()).data?.entities[device.path],
    ).toMatchObject({ mappingEnabled: true });
    expect(transport.baseQuery).toHaveBeenLastCalledWith(
      { url: 'novastar/mapping', method: 'PUT', body: command, responseHandler: 'text' },
      expect.anything(),
      undefined,
    );
    expect(transport.baseQuery).toHaveBeenCalledTimes(2);
    store.dispatch(api.util.resetApiState());
  });

  it.each([
    ['?host=10.20.0.123&version=5.6.7', undefined],
    ['?host=10.20.0.123', '5.7.8'],
    ['?host=10.20.0.123&version=5.8.0', '5.7.8'],
  ])('blocks mapping for %s and session %s', async (search, sessionVersion) => {
    const { api, store } = await load(true, search, sessionVersion);
    await expect(
      store
        .dispatch(api.endpoints.setMapping.initiate({ path: 'MCTRL-300', enabled: true }))
        .unwrap(),
    ).rejects.toMatchObject({ status: 404 });
    expect(transport.baseQuery).not.toHaveBeenCalled();
    store.dispatch(api.util.resetApiState());
  });

  it('ignores a late acknowledgement after disconnect and reconnect', async () => {
    const { api, store } = await load();
    const path = 'MCTRL-300';
    const device = { path, connected: true, isBusy: false, mappingEnabled: null };
    transport.baseQuery.mockResolvedValueOnce({ data: [device] });
    await store.dispatch(api.endpoints.getNovastars.initiate()).unwrap();

    let acknowledge!: (value: { data: string }) => void;
    transport.baseQuery.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          acknowledge = resolve;
        }),
    );
    const pending = store.dispatch(api.endpoints.setMapping.initiate({ path, enabled: true }));
    for (const connected of [false, true]) {
      store.dispatch(
        api.util.updateQueryData('getNovastars', undefined, snapshot => {
          const current = snapshot.entities[path];
          if (current) current.connected = connected;
        }),
      );
    }

    acknowledge({ data: '' });
    await pending.unwrap();
    expect(
      api.endpoints.getNovastars.select()(store.getState()).data?.entities[path],
    ).toMatchObject({ connected: true, mappingEnabled: null });
    store.dispatch(api.util.resetApiState());
  });
});
