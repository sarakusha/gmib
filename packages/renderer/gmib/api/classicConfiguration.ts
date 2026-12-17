import type { CardCalibrationRequest, CardCalibrationResult } from '/@common/cardCalibration';
import { supportsFeature } from '/@common/capabilities';
import { isTaurusPath } from '/@common/novastar';
import {
  type ClassicConfigurationDevice,
  type ClassicConfigurationExport,
  type ClassicConfigurationFile,
  MAX_CLASSIC_FILE_BYTES,
} from '/@common/classicConfiguration';
import type { ClassicTopologyInspection, ClassicTopologyState } from '/@common/classicTopology';
import type { ClassicEthernetReport } from '/@common/classicEthernet';
import type {
  ClassicCardApplyResult,
  ClassicCardInspection,
  ClassicCardTarget,
} from '/@common/classicReceivingCard';
import { isRemoteSession, version as remoteVersion } from '/@common/remote';

import baseQuery from '../../common/authBaseQuery';
import type { RootState } from '../store';
import novastarApi from './novastar';

type WithFile = ClassicConfigurationDevice & { file: ClassicConfigurationFile };
type TopologyWrite = ClassicConfigurationDevice & { expectedRevision: string };
type ApplyCard = WithFile & {
  expectedRevision?: string;
  cabinetIndex: number;
  targets: ClassicCardTarget[];
  persist: boolean;
  confirmEmbeddedFlash?: boolean;
  compatibilityConfirmation?: string;
};

export async function readClassicConfigurationFile(file: File): Promise<ClassicConfigurationFile> {
  if (!file.size || file.size > MAX_CLASSIC_FILE_BYTES) {
    throw new Error(
      `Размер файла должен быть от 1 байта до ${MAX_CLASSIC_FILE_BYTES / 1024 / 1024} МБ`,
    );
  }
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = reader.result;
      if (typeof data !== 'string') {
        reject(new Error('Не удалось прочитать файл конфигурации'));
        return;
      }
      resolve(data.slice(data.indexOf(',') + 1));
    };
    reader.onerror = () => reject(new Error('Не удалось прочитать файл конфигурации'));
    reader.readAsDataURL(file);
  });
  return { filename: file.name, content };
}

function request<Result>(operation: string) {
  return async (
    body: ClassicConfigurationDevice & {
      file?: ClassicConfigurationFile;
      compatibilityConfirmation?: string;
    },
    api: Parameters<typeof baseQuery>[1],
    extra: Parameters<typeof baseQuery>[2],
  ) => {
    const version = (api.getState() as RootState).config?.version ?? remoteVersion;
    const taurus =
      isTaurusPath(body.path) &&
      operation !== 'diagnose-ethernet' &&
      operation !== 'start-ethernet';
    if (
      operation === 'calibration' &&
      !supportsFeature('novastarCardCalibration', version, isRemoteSession)
    )
      return { error: { status: 404, data: 'Для коррекции с плат нужен GMIB 5.8.1' } };
    if (
      !supportsFeature(
        taurus ? 'taurusConfiguration' : 'novastarConfiguration',
        version,
        isRemoteSession,
      )
    ) {
      return { error: { status: 404, data: 'Конфигурация недоступна на этом хосте' } };
    }
    if (
      (operation === 'diagnose-ethernet' || operation === 'start-ethernet') &&
      !supportsFeature('novastarEthernetDiagnostics', version, isRemoteSession)
    )
      return { error: { status: 404, data: 'Диагностика Ethernet недоступна на этом хосте' } };
    if (
      (operation === 'export-cards' || body.file?.filename.toLowerCase().endsWith('.oscfg')) &&
      !supportsFeature('novastarCardBackup', version, isRemoteSession)
    )
      return { error: { status: 404, data: 'Резервная копия OSCFG недоступна на этом хосте' } };
    if (
      operation === 'save-card' &&
      !supportsFeature('novastarSaveAppliedCards', version, isRemoteSession)
    )
      return {
        error: { status: 404, data: 'Отдельное сохранение RCFGX недоступно на этом хосте' },
      };
    if (
      (operation === 'apply-topology' || operation === 'restore-topology') &&
      !supportsFeature('novastarTopologyRevision', version, isRemoteSession)
    ) {
      return {
        error: {
          status: 409,
          data: 'Для записи схемы обновите удалённый GMIB до 5.8.1 или новее.',
        },
      };
    }
    if (
      operation === 'export-topology' &&
      !supportsFeature('novastarTopologyBackup', version, isRemoteSession)
    )
      return { error: { status: 404, data: 'Экспорт SCR недоступен на этом хосте' } };
    if (
      operation === 'apply-card' &&
      body.file?.filename.toLowerCase().endsWith('.ncp') &&
      !supportsFeature('novastarNcpPreflight', version, isRemoteSession)
    ) {
      return {
        error: { status: 409, data: 'Для записи NCP обновите удалённый GMIB до 5.8.1 или новее.' },
      };
    }
    if (
      body.compatibilityConfirmation &&
      !supportsFeature('novastarRcfgxCompatibility', version, isRemoteSession)
    )
      return { error: { status: 409, data: 'Проверка RCFGX требует GMIB 5.8.1 или новее.' } };
    const result = await baseQuery(
      {
        url: `novastar/configuration/${taurus ? 'taurus/' : ''}${operation}`,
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

const topologyTag = (_result: unknown, _error: unknown, device: ClassicConfigurationDevice) => [
  { type: 'ClassicTopology' as const, id: device.connectionId },
];

const classicApi = novastarApi
  .enhanceEndpoints({ addTagTypes: ['ClassicTopology'] })
  .injectEndpoints({
    endpoints: build => ({
      runCardCalibration: build.mutation<CardCalibrationResult, CardCalibrationRequest>({
        queryFn: request<CardCalibrationResult>('calibration'),
        invalidatesTags: (result, error, device) =>
          error?.status === 409 ? topologyTag(result, error, device) : [],
      }),
      diagnoseClassicEthernet: build.mutation<ClassicEthernetReport, ClassicConfigurationDevice>({
        queryFn: request<ClassicEthernetReport>('diagnose-ethernet'),
      }),
      startClassicEthernet: build.mutation<
        { started: number },
        TopologyWrite & { targets: ClassicCardTarget[]; confirmReset: true }
      >({
        queryFn: request<{ started: number }>('start-ethernet'),
      }),
      getClassicConfiguration: build.query<ClassicTopologyState, ClassicConfigurationDevice>({
        queryFn: request<ClassicTopologyState>('read'),
        providesTags: topologyTag,
      }),
      inspectClassicTopology: build.mutation<ClassicTopologyInspection, WithFile>({
        queryFn: request<ClassicTopologyInspection>('inspect-topology'),
      }),
      exportClassicTopology: build.mutation<ClassicConfigurationExport, TopologyWrite>({
        queryFn: request<ClassicConfigurationExport>('export-topology'),
      }),
      exportClassicCards: build.mutation<ClassicConfigurationExport, TopologyWrite>({
        queryFn: request<ClassicConfigurationExport>('export-cards'),
      }),
      applyClassicTopology: build.mutation<ClassicTopologyState, WithFile & TopologyWrite>({
        queryFn: request<ClassicTopologyState>('apply-topology'),
        invalidatesTags: topologyTag,
      }),
      restoreClassicTopology: build.mutation<ClassicTopologyState, TopologyWrite>({
        queryFn: request<ClassicTopologyState>('restore-topology'),
        invalidatesTags: topologyTag,
      }),
      inspectClassicCard: build.mutation<ClassicCardInspection, WithFile>({
        queryFn: request<ClassicCardInspection>('inspect-card'),
      }),
      applyClassicCard: build.mutation<ClassicCardApplyResult, ApplyCard>({
        queryFn: request<ClassicCardApplyResult>('apply-card'),
      }),
      saveClassicCard: build.mutation<
        ClassicCardApplyResult,
        ClassicConfigurationDevice & { saveToken: string }
      >({
        queryFn: request<ClassicCardApplyResult>('save-card'),
      }),
    }),
  });

export const {
  useRunCardCalibrationMutation,
  useDiagnoseClassicEthernetMutation,
  useStartClassicEthernetMutation,
  useGetClassicConfigurationQuery,
  useInspectClassicTopologyMutation,
  useExportClassicTopologyMutation,
  useExportClassicCardsMutation,
  useApplyClassicTopologyMutation,
  useRestoreClassicTopologyMutation,
  useInspectClassicCardMutation,
  useApplyClassicCardMutation,
  useSaveClassicCardMutation,
} = classicApi;

export default classicApi;
