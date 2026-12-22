import { supportsFeature } from '/@common/capabilities';
import type { ClassicConfigurationDevice } from '/@common/classicConfiguration';
import type {
  CabinetTestRequest,
  CabinetTestResult,
  ScreenCheckOperation,
  ScreenCheckReport,
  ScreenScanRequest,
} from '/@common/novastarScreenCheck';
import { isRemoteSession, version as remoteVersion } from '/@common/remote';

import baseQuery from '../../common/authBaseQuery';
import type { RootState } from '../store';
import novastarApi from './novastar';

function checkRequest<Result>(action: 'scan' | 'test' | 'stop') {
  return async (
    body: ClassicConfigurationDevice,
    api: Parameters<typeof baseQuery>[1],
    extra: Parameters<typeof baseQuery>[2],
  ) => {
    const version = (api.getState() as RootState).config?.version ?? remoteVersion;
    if (!supportsFeature('novastarScreenCheck', version, isRemoteSession))
      return { error: { status: 404, data: 'Проверка экрана доступна только локально.' } };
    const result = await baseQuery(
      {
        url: 'novastar/screen-check/' + action,
        method: 'POST',
        body,
        responseHandler: 'content-type',
      },
      api,
      extra,
    );
    return result.error ? { error: result.error } : { data: result.data as Result };
  };
}

export const { useScanScreenMutation, useTestCabinetMutation, useStopCabinetTestMutation } =
  novastarApi.injectEndpoints({
    endpoints: build => ({
      scanScreen: build.mutation<ScreenCheckReport, ScreenScanRequest>({
        queryFn: checkRequest<ScreenCheckReport>('scan'),
      }),
      testCabinet: build.mutation<CabinetTestResult, CabinetTestRequest>({
        queryFn: checkRequest<CabinetTestResult>('test'),
      }),
      stopCabinetTest: build.mutation<void, ScreenCheckOperation>({
        queryFn: checkRequest<void>('stop'),
      }),
    }),
  });
