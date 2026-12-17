import { supportsFeature } from '/@common/capabilities';
import type { CharonChanges, CharonList } from '/@common/charon';
import { isRemoteSession, version as remoteVersion } from '/@common/remote';

import baseQuery from '../../common/authBaseQuery';
import type { RootState } from '../store';
import configApi from './config';

export const supportsManualCharon = (version?: string) =>
  supportsFeature('charonManual', version ?? remoteVersion, isRemoteSession);

async function request(
  changes: CharonChanges | void,
  api: Parameters<typeof baseQuery>[1],
  options: Parameters<typeof baseQuery>[2],
) {
  if (!supportsManualCharon((api.getState() as RootState).config?.version)) {
    return { error: { status: 404, data: undefined } };
  }
  const result = await baseQuery(
    {
      url: 'charon',
      responseHandler: 'content-type',
      ...(changes && { method: 'PUT', body: changes }),
    },
    api,
    options,
  );
  return result.error ? { error: result.error } : { data: result.data as CharonList };
}

const charonApi = configApi.injectEndpoints({
  endpoints: build => ({
    getCharon: build.query<CharonList, void>({ queryFn: request, keepUnusedDataFor: 0 }),
    updateCharon: build.mutation<CharonList, CharonChanges>({ queryFn: request }),
  }),
});

export default charonApi;
