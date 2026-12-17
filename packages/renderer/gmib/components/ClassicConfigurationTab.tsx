import FolderOpenIcon from '@mui/icons-material/FolderOpen';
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
  IconButton,
  LinearProgress,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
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
import { isRemoteSession, version as remoteVersion } from '/@common/remote';

import ClassicTopologyPreview from './ClassicTopologyPreview';
import FilenameEllipsis from './FilenameEllipsis';
import TaurusOperationDialog from './TaurusOperationDialog';

import type {
  ClassicConfigurationExport,
  ClassicConfigurationFile,
} from '/@common/classicConfiguration';
import type { ClassicCardInspection, ClassicCardProgress } from '/@common/classicReceivingCard';
import type {
  ClassicTopologyInspection,
  ClassicTopologySummary,
  ClassicTopologyTarget,
} from '/@common/classicTopology';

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

const targetKey = ({ sender, port, receivingCard }: ClassicTopologyTarget): string =>
  [sender, port, receivingCard].join(':');

const ConfigurationSection: React.FC<
  React.PropsWithChildren<{
    title: string;
    action: React.ReactNode;
  }>
> = ({ title, action, children }) => {
  const headingId = useId();
  return (
    <Box component="section" aria-labelledby={headingId}>
      <Stack
        direction="row"
        sx={{
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          columnGap: 1,
          minHeight: 44,
          px: 2,
          py: 0.5,
          bgcolor: theme => alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity),
        }}
      >
        <Typography
          id={headingId}
          component="h2"
          variant="h6"
          sx={{ fontWeight: 600, fontSize: 18 }}
        >
          {title}
        </Typography>
        {action}
      </Stack>
      <Stack spacing={1.5} sx={{ px: 2, pt: 1.5 }}>
        {children}
      </Stack>
    </Box>
  );
};

const TopologyTable: React.FC<{
  title: string;
  heading?: string | null;
  topology: ClassicTopologySummary;
}> = ({ title, heading = title, topology }) => (
  <Box>
    {heading && (
      <Typography component="h3" variant="subtitle1">
        {heading}
      </Typography>
    )}
    {topology.screens.length ? (
      <Box sx={{ overflowX: 'auto' }}>
        <Table size="small" aria-label={title}>
          <TableHead>
            <TableRow>
              <TableCell>Экран</TableCell>
              <TableCell>Размер</TableCell>
              <TableCell>Смещение</TableCell>
              <TableCell>Порты</TableCell>
              <TableCell>Карты</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {topology.screens.map((screen, index) => (
              <TableRow key={index}>
                <TableCell>{index + 1}</TableCell>
                <TableCell>
                  {screen.width}×{screen.height}
                </TableCell>
                <TableCell>
                  {screen.offset ? `${screen.offset.x}, ${screen.offset.y}` : '—'}
                </TableCell>
                <TableCell>{screen.ports.map(port => port + 1).join(', ') || '—'}</TableCell>
                <TableCell>{screen.cards}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>
    ) : (
      <Typography color="text.secondary">Нет настроенных экранов.</Typography>
    )}
  </Box>
);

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
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
      {heading && (
        <Typography component="h3" variant="subtitle1" sx={{ flexShrink: 0 }}>
          {heading}
        </Typography>
      )}
      <FilenameEllipsis
        filename={filename}
        placeholder={label}
        sx={{
          flexGrow: 1,
          ...(heading && { justifyContent: 'flex-end', color: 'text.secondary' }),
        }}
      />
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
      <IconButton aria-label={label} onClick={() => inputRef.current?.click()} disabled={disabled}>
        <FolderOpenIcon />
      </IconButton>
    </Stack>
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
  progress?: ClassicCardProgress | null;
  selected: boolean;
}> = ({ path, connectionId, deviceBusy, selected, progress }) => {
  const address = { path, connectionId };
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
  const portGroups = Map.groupBy(knownTargets, target => `${target.sender}:${target.port}`);
  const selectByPort =
    portGroups.size > 1 && supportsFeature('novastarCardPortSelection', version, isRemoteSession);
  const unsupportedNcp =
    card?.inspection.format === 'ncp' &&
    (!supportsFeature('novastarNcpPreflight', version, isRemoteSession) ||
      (isRemoteSession && card.inspection.cabinets.some(item => item.modelId === undefined)));
  const flashOperations = card?.inspection.format === 'ncp' ? (cabinet?.flashOperations ?? []) : [];
  const erasesFlash = flashOperations.some(operation => operation.kind === 'erase');
  const storesFlash = flashOperations.some(operation => operation.kind === 'store');
  let flashWarning: string | undefined;
  if (erasesFlash) {
    flashWarning = storesFlash
      ? 'Команды NCP очистят флеш-память выбранных карт и сохранят параметры.'
      : 'Команды NCP очистят флеш-память выбранных карт.';
  } else if (storesFlash) {
    flashWarning = 'Команды NCP сохранят параметры во флеш-память выбранных карт.';
  }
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
    try {
      if (confirmation === 'card' && card && cabinet && targets.length) {
        setPendingSave(undefined);
        const result = await applyCard({
          ...address,
          file: card.file,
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
        } else setError(errorMessage(reason));
      }
    } finally {
      if (request === generation.current) {
        locked.current = false;
        setOperation(undefined);
      }
    }
  };

  let cardConfirmationText = 'Параметры будут применены без сохранения во флеш-память.';
  if (flashWarning) {
    cardConfirmationText = flashWarning;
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
  const toggleTarget = (key: string, checked: boolean) =>
    setSelectedTargets(previous =>
      checked ? [...previous, key] : previous.filter(target => target !== key),
    );

  if (!selected) return null;
  if (unavailable) {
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
          !unsupportedTopology &&
          supportsBackup && (
            <Button
              size="small"
              startIcon={<SaveAsIcon />}
              disabled={busy || !writable}
              onClick={() => void saveConfiguration('scr')}
            >
              Сохранить текущую в SCR
            </Button>
          )
        }
      >
        {state && (
          <TopologyTable
            title={topologyStatus ?? 'Текущая топология'}
            heading={topologyStatus ?? (topology ? 'Текущая' : null)}
            topology={state.current}
          />
        )}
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
                <ClassicTopologyPreview
                  current={state.current}
                  target={topology.inspection.target}
                />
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
                .map(warning => (
                  <Alert severity="warning" key={warning}>
                    {warning}
                  </Alert>
                ))
            )}
          </>
        )}
        {unsupportedTopology ? (
          <Alert severity="info">
            Для записи и восстановления схемы обновите удалённый GMIB до 5.8.1 или новее.
          </Alert>
        ) : (
          <Stack
            direction="row"
            spacing={1}
            useFlexGap
            sx={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}
          >
            <Button
              startIcon={<RestoreIcon />}
              disabled={busy || !canConfirm.restore}
              onClick={() => setConfirmation('restore')}
            >
              Восстановить исходную схему
            </Button>
            <Button
              variant="contained"
              startIcon={<SaveAltIcon />}
              disabled={busy || !canConfirm.topology}
              onClick={() => setConfirmation('topology')}
            >
              Применить SCR
            </Button>
          </Stack>
        )}
      </ConfigurationSection>
      <ConfigurationSection
        title="Приёмные карты"
        action={
          supportsCardBackup && (
            <Button
              size="small"
              startIcon={<SaveAsIcon />}
              disabled={busy || !writable || !state?.current.targets.length}
              onClick={() => void saveConfiguration('oscfg')}
            >
              Сохранить все карты в OSCFG
            </Button>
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
        <FilePicker
          accept={supportsCardBackup ? '.rcfgx,.ncp,.oscfg' : '.rcfgx,.ncp'}
          label={supportsCardBackup ? 'Выбрать RCFGX, NCP или OSCFG' : 'Выбрать RCFGX или NCP'}
          filename={cardFilename}
          disabled={blocked || Boolean(operation || confirmation) || reading === 'topology'}
          onSelect={file => void loadFile('card', file)}
        />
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
              {card.inspection.cabinets.map(item => (
                <MenuItem key={item.index} value={item.index}>
                  {fromBackup
                    ? `Профиль ${item.index + 1} · карт: ${item.targets?.length ?? 0}`
                    : item.name || `Кабинет ${item.index + 1}`}
                  {item.model ? ` (${item.model})` : ''}
                </MenuItem>
              ))}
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
            {flashWarning && <Alert severity="warning">{flashWarning}</Alert>}
            {fromBackup && (
              <Typography variant="body2" color="text.secondary">
                Из OSCFG можно применить только параметры карт по исходным адресам. Схема экрана
                останется без изменений.
                {cabinet &&
                  ` Доступно карт в текущей схеме: ${knownTargets.length} из ${originalAddresses?.size}.`}
              </Typography>
            )}
            <Typography variant="subtitle1">Карты для записи</Typography>
            {knownTargets.length > 1 && (
              <FormControlLabel
                control={
                  <Checkbox
                    disabled={busy || unsupportedNcp}
                    checked={targets.length === knownTargets.length}
                    indeterminate={targets.length > 0 && targets.length < knownTargets.length}
                    onChange={event => {
                      setSelectedTargets(event.target.checked ? knownTargets.map(targetKey) : []);
                    }}
                  />
                }
                label="Выбрать все карты"
              />
            )}
            {knownTargets.length ? (
              <Stack sx={{ maxHeight: 240, overflowY: 'auto', px: 1 }}>
                {Array.from(portGroups, ([portKey, group]) => {
                  const portLabel = `Контроллер ${group[0].sender + 1}, порт ${group[0].port + 1}`;
                  const keys = group.map(targetKey);
                  const count = keys.filter(key => selectedKeys.has(key)).length;
                  return (
                    <React.Fragment key={portKey}>
                      {selectByPort && (
                        <FormControlLabel
                          label={`${portLabel} (${count} из ${group.length})`}
                          control={
                            <Checkbox
                              disabled={busy || unsupportedNcp}
                              checked={count === group.length}
                              indeterminate={count > 0 && count < group.length}
                              onChange={event => {
                                const next = new Set(selectedKeys);
                                for (const key of keys) {
                                  if (event.target.checked) next.add(key);
                                  else next.delete(key);
                                }
                                setSelectedTargets([...next]);
                              }}
                            />
                          }
                        />
                      )}
                      {group.map(target => {
                        const key = targetKey(target);
                        return (
                          <FormControlLabel
                            key={key}
                            sx={selectByPort ? { pl: 3 } : undefined}
                            control={
                              <Checkbox
                                checked={selectedKeys.has(key)}
                                disabled={busy || unsupportedNcp}
                                onChange={event => toggleTarget(key, event.target.checked)}
                              />
                            }
                            label={
                              selectByPort
                                ? `Карта ${target.receivingCard + 1}`
                                : `${portLabel}, карта ${target.receivingCard + 1}`
                            }
                          />
                        );
                      })}
                    </React.Fragment>
                  );
                })}
              </Stack>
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
                  <ClassicTopologyPreview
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
