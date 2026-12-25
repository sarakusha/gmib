import GridIcon from '@mui/icons-material/GridView';
import RestoreIcon from '@mui/icons-material/Restore';
import SaveAltIcon from '@mui/icons-material/SaveAlt';
import SaveAsIcon from '@mui/icons-material/SaveAs';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useSnackbar } from 'notistack';
import React, { useId, useLayoutEffect, useRef, useState } from 'react';

import {
  readClassicConfigurationFile,
  useApplyClassicCardMutation,
  useApplyClassicTopologyMutation,
  useExportClassicCardsMutation,
  useExportClassicTopologyMutation,
  useGetClassicConfigurationQuery,
  useInspectClassicCardMutation,
  useInspectClassicTopologyMutation,
  useRestoreClassicTopologyMutation,
  useSaveClassicCardMutation,
} from '../api/classicConfiguration';
import { useSelector } from '../store';
import { selectSessionVersion } from '../store/selectors';

import { supportsFeature } from '/@common/capabilities';
import { formatNcpCardModel } from '/@common/receivingCardModel';
import { isRemoteSession, version as remoteVersion } from '/@common/remote';

import ReceivingCardSelection, {
  receivingCardSelectionKey as targetKey,
} from './ReceivingCardSelection';
import TaurusConfigurationTab from './TaurusConfigurationTab';
import ReceivingCardCalibration, { type CalibrationViewState } from './ReceivingCardCalibration';
import TaurusNcpConfiguration from './TaurusNcpConfiguration';
import type { Novastar } from '/@common/novastar';
import TopologyPreview, { TopologyTable, TopologyWarning } from './TopologyPreview';
import {
  ConfigurationAction,
  ConfigurationFile,
  ConfigurationSection,
} from './ConfigurationSection';
import TaurusOperationDialog from './TaurusOperationDialog';

import type {
  ClassicConfigurationExport,
  ClassicConfigurationFile,
} from '/@common/classicConfiguration';
import type { ClassicCardInspection, ClassicCardProgress } from '/@common/classicReceivingCard';
import type { ClassicTopologyInspection, ClassicTopologyTarget } from '/@common/classicTopology';

const isNotFound = (error: unknown): boolean =>
  Boolean(
    error &&
    typeof error === 'object' &&
    ('originalStatus' in error
      ? error.originalStatus === 404
      : 'status' in error && error.status === 404),
  );

const errorMessage = (error: unknown): string => {
  if (typeof error === 'object' && error !== null) {
    if ('data' in error) {
      const { data } = error;
      if (typeof data === 'string' && data.trim() && !data.trimStart().startsWith('<')) return data;
      if (data && typeof data === 'object' && 'message' in data) return String(data.message);
    }
    if ('message' in error && typeof error.message === 'string') return error.message;
  }
  return 'Не удалось выполнить операцию.';
};

const FilePicker: React.FC<{
  accept: string;
  heading?: string;
  label: string;
  filename: string;
  disabled: boolean;
  onSelect: (file: File) => void;
}> = ({ accept, heading, label, filename, disabled, onSelect }) => {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <ConfigurationFile
      heading={heading}
      label={label}
      filename={filename}
      disabled={disabled}
      onClick={() => inputRef.current?.click()}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        hidden
        disabled={disabled}
        onChange={event => {
          const input = event.currentTarget;
          const file = input.files?.[0];
          input.value = '';
          if (file) onSelect(file);
        }}
      />
    </ConfigurationFile>
  );
};

type Confirmation = 'topology' | 'restore' | 'card' | 'save';
type FileKind = 'topology' | 'card';
const confirmationTitles = {
  topology: 'Записать топологию SCR?',
  restore: 'Восстановить исходную схему?',
  card: 'Применить конфигурацию приёмных карт?',
  save: 'Сохранить применённые параметры во флеш-память?',
};

const operationTitles = {
  inspectTopology: 'Проверка файла SCR',
  exportTopology: 'Чтение схемы для сохранения',
  exportCards: 'Создание резервной копии OSCFG',
  inspectCard: 'Проверка файла приёмных карт',
  topology: 'Запись топологии SCR',
  restore: 'Восстановление топологии',
  card: 'Запись параметров приёмных карт',
  save: 'Проверка и сохранение параметров',
};

const phaseTitles = {
  read: 'Чтение параметров для OSCFG',
  check: 'Проверка карт',
  write: 'Запись параметров',
  save: 'Сохранение во флеш-память',
};

// GMIB 5.8.0 sends this notice on both read and SCR preview, even for compatible files.
const legacyRgbNotice =
  'Доступна обычная RGB-схема MCTRL300. Расширенный виртуальный режим недоступен.';
const ncpEraseWarning = 'Команды NCP очистят флеш-память выбранных карт.';

// Older hosts embed routine layout changes in the SCR warning list.
const legacyPreviewNotices = new Set([
  legacyRgbNotice,
  'Сохранённая топология экрана будет заменена.',
  'Меняются адреса карт. При загрузке и восстановлении в картах за пределами выбранной схемы могут остаться прежние параметры.',
]);

function excludesCards(current: ClassicTopologyTarget[], next: ClassicTopologyTarget[]) {
  const addresses = new Set(next.map(targetKey));
  return current.some(card => !addresses.has(targetKey(card)));
}

const ClassicConfigurationTab: React.FC<{
  path: string;
  connectionId: string;
  deviceBusy: boolean;
  taurus?: Novastar['taurus'];
  progress?: ClassicCardProgress | null;
  selected: boolean;
}> = ({ path, connectionId, deviceBusy, selected, progress, taurus }) => {
  const address = { path, connectionId };
  const [calibration, setCalibration] = useState<CalibrationViewState>(() => ({
    selected: new Set(),
  }));
  const clearCalibration = () => setCalibration({ selected: new Set() });
  const version = useSelector(selectSessionVersion) ?? remoteVersion;
  const { enqueueSnackbar } = useSnackbar();
  const {
    currentData: state,
    error: queryError,
    isFetching,
    refetch,
  } = useGetClassicConfigurationQuery(address, {
    skip: !selected,
    refetchOnMountOrArgChange: true,
  });
  const [inspectTopology] = useInspectClassicTopologyMutation();
  const [applyTopology] = useApplyClassicTopologyMutation();
  const [exportTopology] = useExportClassicTopologyMutation();
  const [exportCards] = useExportClassicCardsMutation();
  const [restoreTopology] = useRestoreClassicTopologyMutation();
  const [inspectCard] = useInspectClassicCardMutation();
  const [applyCard] = useApplyClassicCardMutation();
  const [saveCard] = useSaveClassicCardMutation();
  const [pendingSave, setPendingSave] = useState<{ token: string; targets: string }>();
  const [omittedTables, setOmittedTables] = useState<ClassicConfigurationExport['omittedTables']>();
  const [topology, setTopology] = useState<{
    file: ClassicConfigurationFile;
    inspection: ClassicTopologyInspection;
    stale?: boolean;
  }>();
  const [card, setCard] = useState<{
    file: ClassicConfigurationFile;
    inspection: ClassicCardInspection;
  }>();
  const [showLayout, setShowLayout] = useState(false);
  const [topologyFilename, setTopologyFilename] = useState('');
  const [cardFilename, setCardFilename] = useState('');
  const [cabinetIndex, setCabinetIndex] = useState<number | ''>('');
  const [selectedTargets, setSelectedTargets] = useState<string[]>([]);
  const [persist, setPersist] = useState(false);
  const [reading, setReading] = useState<FileKind>();
  const [operation, setOperation] = useState<keyof typeof operationTitles>();
  const cardProgress =
    operation === 'card' || operation === 'save' || operation === 'exportCards'
      ? progress
      : undefined;
  const [error, setError] = useState<string>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [compatibility, setCompatibility] = useState<{
    warnings: string[];
    confirmation: string;
  }>();
  const generation = useRef(0);
  const locked = useRef(false);
  const blockedRef = useRef(false);
  const lastTopology = useRef<string | undefined>(undefined);
  const titleId = useId();
  const cabinet = card?.inspection.cabinets.find(item => item.index === cabinetIndex);
  const fromBackup = card?.inspection.format === 'oscfg';
  const originalAddresses = fromBackup ? new Set(cabinet?.targets?.map(targetKey)) : undefined;
  const allTargets = state?.current.targets ?? [];
  const knownTargets = originalAddresses
    ? allTargets.filter(target => originalAddresses.has(targetKey(target)))
    : allTargets;
  const selectedKeys = new Set(selectedTargets);
  const targets = knownTargets.filter(target => selectedKeys.has(targetKey(target)));
  const selection = targets.map(targetKey).join(',');
  const showSave =
    pendingSave?.targets === selection &&
    supportsFeature('novastarSaveAppliedCards', version, isRemoteSession);
  const selectByPort = supportsFeature('novastarCardPortSelection', version, isRemoteSession);
  const unsupportedNcp =
    card?.inspection.format === 'ncp' &&
    (!supportsFeature('novastarNcpPreflight', version, isRemoteSession) ||
      (isRemoteSession && card.inspection.cabinets.some(item => item.modelId === undefined)));
  const flashOperations = card?.inspection.format === 'ncp' ? (cabinet?.flashOperations ?? []) : [];
  const erasesFlash = flashOperations.some(operation => operation.kind === 'erase');
  const storesFlash = flashOperations.some(operation => operation.kind === 'store');
  const unavailable = isNotFound(queryError);
  const blocked = !selected || deviceBusy || isFetching || unavailable;
  const busy = blocked || Boolean(operation || reading);
  const hasTopology = !queryError && Boolean(state);
  const readWarning = state?.warning === legacyRgbNotice ? undefined : state?.warning;
  const topologyStatus = queryError
    ? 'Последняя прочитанная топология'
    : state?.canWriteTopology === false
      ? 'Сохранённая топология'
      : undefined;
  const unsupportedTopology =
    !supportsFeature('novastarTopologyRevision', version, isRemoteSession) ||
    (isRemoteSession && hasTopology && state?.canWriteTopology !== false && !state?.revision);
  const stalePreview =
    topology?.stale ||
    (topology?.inspection.sourceRevision && topology.inspection.sourceRevision !== state?.revision);
  const writable =
    !unsupportedTopology &&
    hasTopology &&
    state?.canWriteTopology !== false &&
    Boolean(state?.revision);
  const hasLayout =
    !topology &&
    state?.current.screens.some(screen => screen.cabinets?.length) &&
    supportsFeature('novastarCabinetLayout', version, isRemoteSession);
  const supportsBackup = supportsFeature('novastarTopologyBackup', version, isRemoteSession);
  const supportsCardBackup = supportsFeature('novastarCardBackup', version, isRemoteSession);
  const canConfirm = {
    save: hasTopology && showSave,
    topology:
      writable &&
      !stalePreview &&
      Boolean(topology?.inspection.sourceRevision) &&
      topology?.inspection.canApply !== false,
    restore: writable && Boolean(state?.backupAvailable),
    card: hasTopology && !unsupportedNcp && Boolean(cabinet && targets.length),
  };

  useLayoutEffect(() => {
    blockedRef.current = blocked;
  }, [blocked]);

  useLayoutEffect(() => {
    if (!selected) {
      setConfirmation(undefined);
      if (!locked.current) {
        generation.current += 1;
        setReading(undefined);
      }
    }
  }, [selected]);

  useLayoutEffect(() => {
    if (!state?.current || isFetching) return;
    const currentTopology = state.revision ?? JSON.stringify(state.current);
    if (lastTopology.current && lastTopology.current !== currentTopology) {
      clearCalibration();
      setPendingSave(undefined);
      setOmittedTables(undefined);
      setSelectedTargets([]);
      setConfirmation(undefined);
    }
    lastTopology.current = currentTopology;
  }, [state, isFetching]);

  useLayoutEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  const loadFile = async (kind: FileKind, selectedFile: File | ClassicConfigurationFile) => {
    if (blocked || locked.current || (reading && reading !== kind)) return;
    const request = ++generation.current;
    setError(undefined);
    setReading(kind);
    const filename = 'content' in selectedFile ? selectedFile.filename : selectedFile.name;
    if (kind === 'topology') {
      setTopology(undefined);
      setTopologyFilename(filename);
    } else {
      setCard(undefined);
      setPendingSave(undefined);
      setCardFilename(filename);
      setCabinetIndex('');
      setSelectedTargets([]);
      setPersist(false);
    }

    try {
      const file =
        'content' in selectedFile ? selectedFile : await readClassicConfigurationFile(selectedFile);
      if (request !== generation.current || blockedRef.current) return;
      locked.current = true;
      setOperation(kind === 'topology' ? 'inspectTopology' : 'inspectCard');
      const args = { ...address, file };
      if (kind === 'topology') {
        const inspection = await inspectTopology(args).unwrap();
        if (request === generation.current) {
          setTopology({ file, inspection });
          if (inspection.sourceRevision && inspection.sourceRevision !== state?.revision)
            void refetch();
        }
      } else {
        const inspection = await inspectCard(args).unwrap();
        if (request === generation.current) {
          setCard({ file, inspection });
          if (inspection.cabinets.length === 1) setCabinetIndex(inspection.cabinets[0].index);
        }
      }
    } catch (reason) {
      if (request === generation.current) setError(errorMessage(reason));
    } finally {
      if (request === generation.current) {
        locked.current = false;
        setReading(undefined);
        setOperation(undefined);
      }
    }
  };

  const saveConfiguration = async (format: 'scr' | 'oscfg') => {
    const cards = format === 'oscfg';
    if (
      busy ||
      locked.current ||
      !state?.revision ||
      !(cards ? supportsCardBackup : supportsBackup)
    )
      return;
    const request = ++generation.current;
    locked.current = true;
    setError(undefined);
    if (cards) setOmittedTables(undefined);
    setOperation(cards ? 'exportCards' : 'exportTopology');
    try {
      const read = cards ? exportCards : exportTopology;
      const result = await read({
        ...address,
        expectedRevision: state.revision,
      }).unwrap();
      if (
        request !== generation.current ||
        !window.dialogs.saveClassicConfiguration(result.content, format)
      )
        return;
      if (cards && result.omittedTables?.length) {
        setOmittedTables(result.omittedTables);
        return;
      }
      enqueueSnackbar(
        cards ? 'Схема и параметры карт сохранены в OSCFG' : 'Схема сохранена в SCR',
        { variant: 'success' },
      );
    } catch (reason) {
      if (request === generation.current) {
        setError(errorMessage(reason));
        void refetch();
      }
    } finally {
      if (request === generation.current) {
        locked.current = false;
        setOperation(undefined);
      }
    }
  };

  const confirmOperation = async () => {
    if (busy || locked.current || !confirmation || !canConfirm[confirmation]) return;
    const request = ++generation.current;
    locked.current = true;
    setConfirmation(undefined);
    setCompatibility(undefined);
    setError(undefined);
    setOperation(confirmation);
    if (confirmation !== 'save') clearCalibration();
    try {
      if (confirmation === 'card' && card && cabinet && targets.length) {
        setPendingSave(undefined);
        const result = await applyCard({
          ...address,
          file: card.file,
          ...(taurus ? { expectedRevision: state?.revision } : {}),
          cabinetIndex: cabinet.index,
          targets,
          persist: card.inspection.format !== 'ncp' && persist,
          ...(flashOperations.length ? { confirmEmbeddedFlash: true } : {}),
          ...(compatibility ? { compatibilityConfirmation: compatibility.confirmation } : {}),
        }).unwrap();
        if (request === generation.current) {
          if (result.saveToken && card.inspection.format !== 'ncp' && !persist)
            setPendingSave({ token: result.saveToken, targets: selection });
          enqueueSnackbar(result.message, { variant: 'success' });
        }
      } else if (confirmation === 'save' && pendingSave) {
        const result = await saveCard({ ...address, saveToken: pendingSave.token }).unwrap();
        if (request === generation.current) {
          setPendingSave(undefined);
          enqueueSnackbar(result.message, { variant: 'success' });
        }
      } else if (confirmation === 'topology' && topology?.inspection.sourceRevision) {
        await applyTopology({
          ...address,
          file: topology.file,
          expectedRevision: topology.inspection.sourceRevision,
        }).unwrap();
        if (request === generation.current) {
          enqueueSnackbar('Топология записана, сохранена и проверена', { variant: 'success' });
          setTopology(undefined);
          setTopologyFilename('');
          setSelectedTargets([]);
        }
      } else if (confirmation === 'restore' && state?.backupAvailable && state.revision) {
        await restoreTopology({ ...address, expectedRevision: state.revision }).unwrap();
        if (request === generation.current) {
          enqueueSnackbar('Исходная схема восстановлена', { variant: 'success' });
          setTopology(undefined);
          setTopologyFilename('');
          setSelectedTargets([]);
        }
      }
    } catch (reason) {
      if (request === generation.current) {
        const detail = (
          reason as
            { data?: { code?: string; warnings?: string[]; confirmation?: string } } | undefined
        )?.data;
        if (
          confirmation === 'card' &&
          detail?.code === 'rcfgx_compatibility' &&
          detail.confirmation &&
          Array.isArray(detail.warnings) &&
          supportsFeature('novastarRcfgxCompatibility', version, isRemoteSession)
        ) {
          setCompatibility({ warnings: detail.warnings, confirmation: detail.confirmation });
          setConfirmation('card');
        } else if (confirmation === 'topology' && topology && detail?.code === 'stale_topology') {
          setTopology({ ...topology, stale: true });
        } else {
          setError(errorMessage(reason));
          if (detail?.code === 'stale_topology') void refetch();
        }
      }
    } finally {
      if (request === generation.current) {
        locked.current = false;
        setOperation(undefined);
      }
    }
  };

  let cardConfirmationText = 'Параметры будут применены без сохранения во флеш-память.';
  if (erasesFlash) {
    cardConfirmationText = storesFlash
      ? 'Команды NCP очистят флеш-память выбранных карт и сохранят параметры.'
      : ncpEraseWarning;
  } else if (storesFlash) {
    cardConfirmationText = 'Команды NCP сохранят параметры во флеш-память выбранных карт.';
  } else if (persist) {
    cardConfirmationText = 'Параметры будут сохранены во флеш-память выбранных карт.';
  }
  const nextLayout =
    confirmation === 'topology'
      ? topology?.inspection.target
      : confirmation === 'restore'
        ? state?.backup?.layout
        : undefined;
  const confirmationText = {
    save: `GMIB повторно сверит параметры всех выбранных карт (${targets.length}) с применённым RCFGX, затем сохранит их без повторной передачи файла.`,
    topology: 'Топология из SCR будет записана, сохранена и проверена на контроллере.',
    restore:
      'GMIB восстановит схему, сохранённую перед первой заменой. Параметры приёмных карт из RCFGX и NCP останутся без изменений.',
    card: `Выбрано карт: ${targets.length}. ${fromBackup ? 'Схема экрана останется без изменений. ' : ''}${cardConfirmationText}`,
  };
  if (!selected) return null;
  if (unavailable) {
    if (taurus)
      return <TaurusConfigurationTab device={{ path, taurus, isBusy: deviceBusy }} selected />;
    return <Alert severity="info">Конфигурация недоступна на этом узле GMIB.</Alert>;
  }

  return (
    <Stack spacing={2.5} sx={{ pb: 2 }}>
      {isFetching && <LinearProgress aria-label="Чтение текущей топологии" />}
      {!isFetching && (queryError || readWarning || state?.canWriteTopology === false) && (
        <Alert
          severity={queryError ? 'error' : 'warning'}
          action={
            <Button
              color="inherit"
              onClick={() => void refetch()}
              disabled={deviceBusy || Boolean(operation || reading)}
            >
              Повторить
            </Button>
          }
        >
          {queryError
            ? errorMessage(queryError)
            : (readWarning ?? 'Актуальная топология недоступна. Запись SCR отключена.')}
        </Alert>
      )}
      {error && <Alert severity="error">{error}</Alert>}
      <ConfigurationSection
        title="Топология"
        action={
          <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 0.5 }}>
            {hasLayout && (
              <ConfigurationAction
                label={showLayout ? 'Скрыть схему' : 'Схема'}
                expanded={showLayout}
                onClick={() => setShowLayout(!showLayout)}
              >
                <GridIcon fontSize="small" />
              </ConfigurationAction>
            )}
            {!unsupportedTopology && supportsBackup && (
              <ConfigurationAction
                label="Сохранить текущую в SCR"
                disabled={busy || !writable}
                onClick={() => void saveConfiguration('scr')}
              >
                <SaveAsIcon fontSize="small" />
              </ConfigurationAction>
            )}
          </Stack>
        }
      >
        {state && (
          <TopologyTable
            title={topologyStatus ?? 'Текущая топология'}
            heading={topologyStatus ?? (topology ? 'Текущая' : null)}
            topology={state.current}
          />
        )}
        {hasLayout && showLayout && state && <TopologyPreview current={state.current} />}
        <FilePicker
          accept=".scr"
          heading={topology && 'Из SCR'}
          label="Выбрать SCR"
          filename={topologyFilename}
          disabled={blocked || Boolean(operation || confirmation) || reading === 'card'}
          onSelect={file => void loadFile('topology', file)}
        />
        {reading === 'topology' && <LinearProgress aria-label="Чтение файла" />}
        {topology && (
          <>
            <TopologyTable
              title="Топология из SCR"
              heading={null}
              topology={topology.inspection.target}
            />
            {state &&
              !stalePreview &&
              !queryError &&
              supportsFeature('novastarCabinetLayout', version, isRemoteSession) && (
                <TopologyPreview current={state.current} target={topology.inspection.target} />
              )}
            {stalePreview && !isFetching && !queryError ? (
              <Alert
                severity="warning"
                action={
                  <Button
                    color="inherit"
                    disabled={busy}
                    onClick={() => void loadFile('topology', topology.file)}
                  >
                    Проверить заново
                  </Button>
                }
              >
                Топология или резервная копия изменилась. Повторите проверку SCR перед записью.
              </Alert>
            ) : (
              topology.inspection.warnings
                .filter(
                  warning =>
                    !legacyPreviewNotices.has(warning) &&
                    (isFetching || queryError || warning !== readWarning),
                )
                .map(warning => <TopologyWarning warning={warning} key={warning} />)
            )}
          </>
        )}
        {unsupportedTopology ? (
          <Alert severity="info">
            Для записи и восстановления схемы обновите удалённый GMIB до 5.8.1 или новее.
          </Alert>
        ) : (
          (state?.backupAvailable || topology) && (
            <Stack
              direction="row"
              spacing={1}
              useFlexGap
              sx={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}
            >
              {state?.backupAvailable && (
                <Button
                  startIcon={<RestoreIcon />}
                  disabled={busy || !canConfirm.restore}
                  onClick={() => setConfirmation('restore')}
                >
                  Восстановить исходную схему
                </Button>
              )}
              {topology && (
                <Button
                  variant="contained"
                  startIcon={<SaveAltIcon />}
                  disabled={busy || !canConfirm.topology}
                  onClick={() => setConfirmation('topology')}
                >
                  Применить SCR
                </Button>
              )}{' '}
            </Stack>
          )
        )}
      </ConfigurationSection>
      <ConfigurationSection
        title="Приёмные карты"
        help={
          taurus && (
            <p>
              Прошивка из NCP устанавливается отдельно. Восстановление схемы не отменяет запись в
              карты.
            </p>
          )
        }
        action={
          supportsCardBackup && (
            <ConfigurationAction
              label="Сохранить все карты в OSCFG"
              disabled={busy || !writable || !state?.current.targets.length}
              onClick={() => void saveConfiguration('oscfg')}
            >
              <SaveAsIcon fontSize="small" />
            </ConfigurationAction>
          )
        }
      >
        {supportsCardBackup && omittedTables && (
          <Alert severity="warning" onClose={() => setOmittedTables(undefined)} closeText="Закрыть">
            Копия OSCFG сохранена без указанных ниже таблиц. Вместо них пришли ответы на предыдущие
            запросы. При восстановлении GMIB не перезапишет эти таблицы.
            <Box sx={{ maxHeight: 120, overflowY: 'auto', mt: 1 }}>
              {omittedTables.map(({ target, tables }) => (
                <div key={targetKey(target)}>
                  Контроллер {target.sender + 1}, порт {target.port + 1}, карта{' '}
                  {target.receivingCard + 1} — {tables.join(', ')}
                </div>
              ))}
            </Box>
          </Alert>
        )}
        {taurus ? (
          <TaurusNcpConfiguration
            path={path}
            topologyKey={state?.revision}
            disabled={busy || !hasTopology || Boolean(confirmation)}
            firmwareProgress={taurus.firmwareProgress}
            ncpProgress={taurus.ncpProgress}
            onBeforeWrite={clearCalibration}
            cardFilename={cardFilename}
            onCardFile={file => {
              if (file) void loadFile('card', file);
              else {
                setCard(undefined);
                setCardFilename('');
                setSelectedTargets([]);
                setPendingSave(undefined);
                setError(undefined);
                setCompatibility(undefined);
              }
            }}
          />
        ) : (
          <FilePicker
            accept={supportsCardBackup ? '.rcfgx,.ncp,.oscfg' : '.rcfgx,.ncp'}
            label={supportsCardBackup ? 'Выбрать RCFGX, NCP или OSCFG' : 'Выбрать RCFGX или NCP'}
            filename={cardFilename}
            disabled={blocked || Boolean(operation || confirmation) || reading === 'topology'}
            onSelect={file => void loadFile('card', file)}
          />
        )}
        {reading === 'card' && <LinearProgress aria-label="Чтение файла" />}
        {card && (
          <>
            <TextField
              select
              size="small"
              label={fromBackup ? 'Профиль из резервной копии' : 'Кабинет из файла'}
              value={cabinetIndex}
              disabled={busy}
              onChange={event => {
                setCabinetIndex(Number(event.target.value));
                setPendingSave(undefined);
                setConfirmation(undefined);
                setSelectedTargets([]);
                setPersist(false);
              }}
            >
              {card.inspection.cabinets.map(item => {
                const model = formatNcpCardModel(item.modelId, item.model);
                return (
                  <MenuItem key={item.index} value={item.index}>
                    {fromBackup
                      ? `Профиль ${item.index + 1} · карт: ${item.targets?.length ?? 0}`
                      : item.name || `Кабинет ${item.index + 1}`}
                    {model && ` · ${model}`}
                  </MenuItem>
                );
              })}
            </TextField>
            {cabinet && (
              <Typography variant="body2">
                Параметров в профиле: {cabinet.parameterCount}
              </Typography>
            )}
            {unsupportedNcp ? (
              <Alert severity="info">
                Для записи NCP обновите удалённый GMIB до 5.8.1 или новее.
              </Alert>
            ) : cabinet?.modelId === null ? (
              <Alert severity="warning">
                В NCP нет идентификатора модели. GMIB проверит доступность карт, но совместимость с
                файлом нужно проверить вручную.
              </Alert>
            ) : null}
            {erasesFlash && <Alert severity="warning">{ncpEraseWarning}</Alert>}
            {fromBackup && (
              <Typography variant="body2" color="text.secondary">
                Из OSCFG можно применить только параметры карт по исходным адресам. Схема экрана
                останется без изменений.
                {cabinet &&
                  ` Доступно карт в текущей схеме: ${knownTargets.length} из ${originalAddresses?.size}.`}
              </Typography>
            )}
            <Typography variant="subtitle1">Карты для записи</Typography>
            {knownTargets.length ? (
              <ReceivingCardSelection
                targets={knownTargets}
                selected={selectedKeys}
                disabled={busy || unsupportedNcp}
                selectByPort={selectByPort}
                onChange={next => setSelectedTargets([...next])}
              />
            ) : (
              <Typography color="text.secondary">
                {fromBackup && !cabinet
                  ? 'Сначала выберите профиль.'
                  : 'Нет адресов приёмных карт для записи.'}
              </Typography>
            )}
            {card.inspection.format !== 'ncp' && (
              <FormControlLabel
                control={
                  <Checkbox
                    checked={persist}
                    disabled={busy}
                    onChange={event => setPersist(event.target.checked)}
                  />
                }
                label="Сохранить во флеш-память"
              />
            )}
            {!unsupportedNcp && (
              <Stack
                direction="row"
                spacing={1}
                useFlexGap
                sx={{ alignSelf: 'flex-end', flexWrap: 'wrap' }}
              >
                {showSave && (
                  <Button
                    disabled={busy || !canConfirm.save}
                    onClick={() => setConfirmation('save')}
                    startIcon={<SaveAsIcon />}
                  >
                    Сохранить применённые параметры
                  </Button>
                )}
                <Button
                  variant="contained"
                  disabled={busy || !canConfirm.card}
                  onClick={() => {
                    setCompatibility(undefined);
                    setConfirmation('card');
                  }}
                >
                  Применить к картам
                </Button>
              </Stack>
            )}
          </>
        )}
      </ConfigurationSection>

      {supportsFeature('novastarCardCalibration', version, isRemoteSession) &&
        state?.revision &&
        allTargets.length > 0 && (
          <ReceivingCardCalibration
            key={state.revision}
            {...address}
            revision={state.revision}
            addresses={allTargets}
            progress={progress}
            state={calibration}
            onChange={setCalibration}
            disabled={busy || !hasTopology || Boolean(confirmation)}
          />
        )}
      <Dialog
        open={Boolean(confirmation)}
        maxWidth={confirmation === 'restore' ? 'md' : 'sm'}
        fullWidth={confirmation === 'restore'}
        onClose={() => setConfirmation(undefined)}
        aria-labelledby={titleId}
      >
        {confirmation && (
          <>
            <DialogTitle id={titleId}>{confirmationTitles[confirmation]}</DialogTitle>
            <DialogContent>
              {confirmation === 'card' && compatibility && (
                <Alert severity="warning" sx={{ mb: 2 }}>
                  RCFGX отличается от текущей конфигурации. Продолжайте, только если хотите изменить
                  эти параметры.
                  {compatibility.warnings.map(warning => (
                    <div key={warning}>{warning}</div>
                  ))}
                </Alert>
              )}
              <DialogContentText>{confirmationText[confirmation]}</DialogContentText>
              {nextLayout && excludesCards(allTargets, nextLayout.targets) && (
                <DialogContentText sx={{ mt: 1 }}>
                  Карты, не вошедшие в схему, могут сохранить прежние настройки.
                </DialogContentText>
              )}
              {confirmation === 'restore' && supportsBackup && state?.backup && (
                <Stack spacing={2} sx={{ mt: 2 }}>
                  <TopologyTable
                    title={
                      state.backup.createdAt
                        ? `Исходная схема от ${new Date(state.backup.createdAt).toLocaleString('ru-RU')}`
                        : 'Исходная схема (дата неизвестна)'
                    }
                    topology={state.backup.layout}
                  />
                  <TopologyPreview
                    current={state.current}
                    target={state.backup.layout}
                    targetTitle="Исходная схема"
                  />
                </Stack>
              )}
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setConfirmation(undefined)}>Отмена</Button>
              <Button
                variant="contained"
                disabled={busy || !canConfirm[confirmation]}
                onClick={() => void confirmOperation()}
              >
                {confirmation === 'card' && compatibility ? 'Всё равно применить' : 'Подтвердить'}
              </Button>
            </DialogActions>
          </>
        )}
      </Dialog>
      <TaurusOperationDialog
        open={Boolean(operation)}
        title={
          cardProgress
            ? phaseTitles[cardProgress.phase]
            : operation
              ? operationTitles[operation]
              : ''
        }
        progress={cardProgress?.percent}
      >
        {cardProgress
          ? `Карта ${cardProgress.card} из ${cardProgress.total} · ${cardProgress.percent}%. Не отключайте питание.`
          : operation && operation in confirmationTitles
            ? 'Не отключайте питание до завершения операции.'
            : undefined}
      </TaurusOperationDialog>
    </Stack>
  );
};

export default ClassicConfigurationTab;
