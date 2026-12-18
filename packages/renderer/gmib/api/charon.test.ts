import { configureStore } from '@reduxjs/toolkit';
import { afterEach, expect, it, vi } from 'vitest';

const changes = { upsert: [{ address: '192.168.23.14', remember: false }], remove: [] };
const list = { manual: [], discovered: [] };

async function load(version?: string, local = false, configVersion?: string) {
  window.history.replaceState(
    {},
    '',
    local ? '/' : '/?host=remote.example&port=9001&version=' + (version ?? ''),
  );
  vi.resetModules();
  vi.stubGlobal('identify', {
    getSecret: () => 'test',
    getIdentifier: () => 'test',
    generateSignature: vi.fn().mockResolvedValue('signed'),
  });
  const fetchMock = vi
    .fn<(request: Request) => Promise<Response>>()
    .mockImplementation(async () => Response.json(list));
  vi.stubGlobal('fetch', fetchMock);
  const { default: api } = await import('./charon');
  const store = configureStore({
    reducer: { [api.reducerPath]: api.reducer, config: () => ({ version: configVersion }) },
    middleware: getDefault => getDefault().concat(api.middleware),
    enhancers: getDefault => getDefault({ autoBatch: { type: 'tick' } }),
  });
  const get = () =>
    store.dispatch(api.endpoints.getCharon.initiate(undefined, { subscribe: false })).unwrap();
  const update = () => store.dispatch(api.endpoints.updateCharon.initiate(changes)).unwrap();
  return { get, update, fetchMock };
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

it.each([
  ['5.8.0', undefined],
  ['5.9.0', '5.8.0'],
])(
  'avoids both requests for unsupported host %s with config %s',
  async (version, configVersion) => {
    const { get, update, fetchMock } = await load(version, false, configVersion);
    await expect(get()).rejects.toMatchObject({ status: 404 });
    await expect(update()).rejects.toMatchObject({ status: 404 });
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it.each([
  ['5.8.1', false],
  ['5.9.0', false],
  ['5.8.0', true],
])('uses authorized requests on %s local=%s', async (version, local) => {
  const { get, update, fetchMock } = await load(version, local, version);
  await expect(get()).resolves.toEqual(list);
  await expect(update()).resolves.toEqual(list);
  const [[read], [write]] = fetchMock.mock.calls;
  const url = 'http://' + (local ? 'localhost' : 'remote.example') + ':9002/api/charon';
  expect(read).toMatchObject({ method: 'GET', url });
  expect(write).toMatchObject({ method: 'PUT', url });
  expect(await write.json()).toEqual(changes);
  for (const request of [read, write]) {
    expect(request.headers.get(local ? 'authorization' : 'x-ni-signature')).toBe(
      local ? 'Bearer test' : 'signed',
    );
  }
});

it('preserves an HTML 404 when the remote version is unknown', async () => {
  const { get, fetchMock } = await load();
  fetchMock.mockResolvedValueOnce(
    new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } }),
  );
  await expect(get()).rejects.toMatchObject({ status: 404 });
});
