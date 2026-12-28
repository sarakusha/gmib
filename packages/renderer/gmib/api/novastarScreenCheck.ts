import { supportsFeature } from '/@common/capabilities';
import type { ClassicConfigurationDevice } from '/@common/classicConfiguration';
import type {
  CabinetTestRequest,
  CabinetTestResult,
  ScanUpdate,
  ScreenCheckOperation,
  ScreenCheckReport,
  ScreenScanRequest,
} from '/@common/novastarScreenCheck';
import { isRemoteSession, version as remoteVersion } from '/@common/remote';

import baseQuery from '../../common/authBaseQuery';
import type { RootState } from '../store';
import novastarApi from './novastar';
import { readScanResponse } from './readScanResponse';

type Progress = { onProgress?: (update: ScanUpdate) => void };

function checkRequest<Result>(action: 'scan' | 'test' | 'stop') {
  return async (
    { onProgress, ...body }: ClassicConfigurationDevice & Progress,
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
        ...(onProgress && { headers: { accept: 'application/x-ndjson' } }),
        responseHandler: onProgress
          ? response => readScanResponse(response, onProgress)
          : 'content-type',
      },
      api,
      extra,
    );
    if (
      onProgress &&
      !result.error &&
      result.data &&
      typeof result.data === 'object' &&
      'message' in result.data
    )
      return { error: { status: 502, data: result.data } };
    return result.error ? { error: result.error } : { data: result.data as Result };
  };
}

export const { useScanScreenMutation, useTestCabinetMutation, useStopCabinetTestMutation } =
  novastarApi.injectEndpoints({
    endpoints: build => ({
      scanScreen: build.mutation<ScreenCheckReport, ScreenScanRequest & Progress>({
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
