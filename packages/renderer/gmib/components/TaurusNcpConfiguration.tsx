import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import MemoryIcon from '@mui/icons-material/Memory';
import SaveAsIcon from '@mui/icons-material/SaveAs';
import SystemUpdateAltIcon from '@mui/icons-material/SystemUpdateAlt';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  FormControl,
  FormControlLabel,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { useSnackbar } from 'notistack';
import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';

import {
  useApplyTaurusFirmwareMutation,
  useApplyTaurusNcpConfigurationMutation,
  useInspectTaurusNcpConfigurationMutation,
  useSaveTaurusNcpConfigurationMutation,
} from '../api/novastar';

import { ConfigurationFile } from './ConfigurationSection';
import { portStripe } from './novastarPort';
import TaurusOperationDialog from './TaurusOperationDialog';

import { formatNcpCardModel, formatReceivingCardModel } from '/@common/receivingCardModel';
import type { ClassicConfigurationFile } from '/@common/classicConfiguration';
import type {
  TaurusFirmwareProgress,
  TaurusNcpInspection,
  TaurusNcpProgress,
  TaurusNcpTarget,
} from '/@common/taurusConfiguration';

const errorMessage = (error: unknown): string | undefined => {
  if (!error) return undefined;
  if (typeof error === 'object' && error !== null && 'data' in error) {
    const { data } = error as { data?: unknown };
    if (typeof data === 'string') return data;
    if (data && typeof data === 'object' && 'error' in data) return String(data.error);
  }
  return error instanceof Error ? error.message : 'Неизвестная ошибка';
};

const isAvailable = (
  target: TaurusNcpTarget,
): target is TaurusNcpTarget & { version: { modelId: number } } =>
  target.version?.modelId !== undefined && target.version.error === undefined;

const detailsSx = {
  '& summary': { cursor: 'pointer', typography: 'subtitle1' },
  '&[open] summary': { mb: 1 },
  overflowWrap: 'anywhere',
} as const;

const actionSx = {
  alignItems: 'center',
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  gap: 1,
} as const;

const tableSx = {
  '& .MuiTableCell-root:not(.MuiTableCell-paddingCheckbox)': { px: 1 },
  '& tbody tr:last-child td': { borderBottom: 0 },
} as const;

const targetKey = (port: number, receivingCard: number): string => `${port}:${receivingCard}`;

const describeTargets = (targets: TaurusNcpTarget[]) => {
  const limit = 3;
  const lines = targets
    .slice(0, limit)
    .map(
      ({ port, receivingCard, version }) =>
        `Порт ${port + 1}, карта ${receivingCard + 1} — ${formatNcpCardModel(version?.modelId)}`,
    );
  if (targets.length > limit) lines.push(`и ещё ${targets.length - limit}`);
  return lines.join('\n');
};

type TaurusNcpSession = {
  filename: string;
  preview?: { topologyKey?: string; inspection: TaurusNcpInspection } | 'stale';
  cabinetIndex: number;
  selectedTargets: string[];
  dataGroupOrder: number[];
};

const ncpSessions = new Map<string, TaurusNcpSession>();

const TaurusNcpConfiguration: React.FC<{
  path: string;
  topologyKey?: string;
  disabled?: boolean;
  onBeforeWrite?: () => void;
  onCardFile?: (file: ClassicConfigurationFile | undefined) => void;
  cardFilename?: string;
  firmwareProgress?: TaurusFirmwareProgress;
  ncpProgress?: TaurusNcpProgress;
}> = ({
  path,
  topologyKey,
  disabled = false,
  onBeforeWrite,
  onCardFile,
  cardFilename,
  firmwareProgress,
  ncpProgress,
}) => {
  const savedSession = ncpSessions.get(path);
  const { enqueueSnackbar } = useSnackbar();
  const [filename, setFilename] = useState(savedSession?.filename ?? '');
  const [preview, setPreview] = useState(savedSession?.preview);
  const stale =
    preview === 'stale' ||
    Boolean(preview && topologyKey !== undefined && preview.topologyKey !== topologyKey);
  const inspection = preview && preview !== 'stale' && !stale ? preview.inspection : undefined;
  const [cabinetIndex, setCabinetIndex] = useState(savedSession?.cabinetIndex ?? 0);
  const [selectedTargets, setSelectedTargets] = useState<Set<string>>(
    new Set(savedSession?.selectedTargets),
  );
  const [confirmed, setConfirmed] = useState(false);
  const [firmwareConfirmed, setFirmwareConfirmed] = useState(false);
  const [dataGroupOrder, setDataGroupOrder] = useState<number[]>(
    savedSession?.dataGroupOrder ?? [],
  );
  const [inspect, inspectionState] = useInspectTaurusNcpConfigurationMutation();
  const [apply, applyState] = useApplyTaurusNcpConfigurationMutation();
  const [applyFirmware, firmwareState] = useApplyTaurusFirmwareMutation();
  const [saveNcp, saveState] = useSaveTaurusNcpConfigurationMutation();
  const busy =
    disabled ||
    inspectionState.isLoading ||
    applyState.isLoading ||
    firmwareState.isLoading ||
    saveState.isLoading;
  const cabinet = inspection?.cabinets[cabinetIndex];
  const operationError =
    errorMessage(inspectionState.error) ??
    errorMessage(applyState.error) ??
    errorMessage(firmwareState.error) ??
    errorMessage(saveState.error);
  const ncpPercent =
    ncpProgress?.progress ??
    (ncpProgress?.total ? (ncpProgress.completed / ncpProgress.total) * 100 : undefined);

  useEffect(() => {
    // Keep an invalidated preview disabled even if the previous SCR is restored.
    if (stale) setPreview('stale');
  }, [stale]);

  useEffect(() => {
    ncpSessions.set(path, {
      filename,
      preview,
      cabinetIndex,
      selectedTargets: [...selectedTargets],
      dataGroupOrder,
    });
  }, [cabinetIndex, dataGroupOrder, filename, preview, path, selectedTargets]);

  const dataGroupsReordered = dataGroupOrder.some((sourceIndex, index) => sourceIndex !== index);

  const rows = useMemo(
    () =>
      [...(inspection?.targets ?? [])].sort(
        (a, b) => a.port - b.port || a.receivingCard - b.receivingCard,
      ),
    [inspection],
  );
  const availableTargets = useMemo(
    () => inspection?.targets.filter(isAvailable) ?? [],
    [inspection],
  );
  const selected = useMemo(
    () =>
      availableTargets.filter(target =>
        selectedTargets.has(targetKey(target.port, target.receivingCard)),
      ),
    [availableTargets, selectedTargets],
  );
  const changeSelection = (targets: Set<string>) => {
    setSelectedTargets(targets);
    setConfirmed(false);
    setFirmwareConfirmed(false);
  };

  const resetSelection = (selectedFile: string) => {
    setFilename(selectedFile);
    setCabinetIndex(0);
    setConfirmed(false);
    setFirmwareConfirmed(false);
    setPreview(undefined);
    setSelectedTargets(new Set());
    setDataGroupOrder([]);
  };

  const inspectFile = (selectedFile: string) => {
    resetSelection(selectedFile);
    void inspect({ path, filename: selectedFile })
      .unwrap()
      .then(result => {
        setPreview({ topologyKey, inspection: result });
        setDataGroupOrder(
          result.cabinets[0]?.dataGroupMapping?.blocks.map(block => block.index) ?? [],
        );
      })
      .catch(() => undefined);
  };

  const selectFile = () => {
    if (onCardFile) {
      const file = window.dialogs.selectTaurusCardFile();
      if (!file) return;
      if ('ncpPath' in file) {
        onCardFile(undefined);
        inspectFile(file.ncpPath);
      } else {
        ncpSessions.delete(path);
        resetSelection('');
        onCardFile(file);
      }
      return;
    }
    const [selectedFile] =
      window.dialogs.showOpenDialogSync({
        title: 'Выбор конфигурации кабинета NovaLCT',
        filters: [{ name: 'NovaLCT cabinet package', extensions: ['ncp'] }],
        properties: ['openFile'],
      }) ?? [];
    if (selectedFile) inspectFile(selectedFile);
  };

  const applyConfiguration = useCallback(() => {
    if (!inspection || !filename || !cabinet || !selected.length || !confirmed) return;
    if (
      !window.confirm(
        `Применить «${cabinet.name}» к выбранным приёмным картам (${selected.length})?`,
      )
    ) {
      return;
    }
    onBeforeWrite?.();
    void apply({
      path,
      filename,
      cabinetIndex,
      dataGroupOrder: dataGroupsReordered ? dataGroupOrder : undefined,
      targets: selected.map(target => ({
        port: target.port,
        receivingCard: target.receivingCard,
      })),
    })
      .unwrap()
      .then(result => {
        enqueueSnackbar(
          `Конфигурация кабинета применена: ${result.completed}/${result.total || selected.length}`,
          { variant: 'success' },
        );
        setConfirmed(false);
      })
      .catch(() => undefined);
  }, [
    onBeforeWrite,
    apply,
    cabinet,
    cabinetIndex,
    confirmed,
    dataGroupOrder,
    dataGroupsReordered,
    enqueueSnackbar,
    filename,
    inspection,
    path,
    selected,
  ]);

  const moveDataGroupBlock = useCallback((index: number, direction: -1 | 1) => {
    setDataGroupOrder(current => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
    setConfirmed(false);
  }, []);

  const saveReorderedNcp = useCallback(() => {
    if (!filename || !cabinet?.dataGroupMapping || !dataGroupsReordered) return;
    const destinationPath = window.dialogs.showSaveDialogSync({
      title: 'Сохранить изменённую конфигурацию NCP',
      defaultPath: filename.replace(/\.ncp$/i, '-DATA.ncp'),
      filters: [{ name: 'NovaLCT cabinet package', extensions: ['ncp'] }],
    });
    if (!destinationPath) return;
    void saveNcp({
      sourcePath: filename,
      destinationPath,
      cabinetIndex,
      dataGroupOrder,
    })
      .unwrap()
      .then(({ filename: savedFilename }) => {
        enqueueSnackbar(`Новый NCP сохранён: ${savedFilename}`, { variant: 'success' });
      })
      .catch(() => undefined);
  }, [
    cabinet,
    cabinetIndex,
    dataGroupOrder,
    dataGroupsReordered,
    enqueueSnackbar,
    filename,
    saveNcp,
  ]);

  const firmware = cabinet?.firmware;
  const firmwareModel = formatNcpCardModel(firmware?.modelId, firmware?.model);
  const incompatibleTargets = useMemo(
    () => selected.filter(target => target.version.modelId !== firmware?.modelId),
    [selected, firmware],
  );
  const incompatibleFirmware = incompatibleTargets.length > 0;

  const applyFirmwareUpdate = useCallback(() => {
    if (
      !inspection ||
      !filename ||
      !firmware ||
      !selected.length ||
      incompatibleFirmware ||
      !firmwareConfirmed
    ) {
      return;
    }
    const targets = selected
      .map(
        target =>
          `порт ${target.port + 1}, карта ${target.receivingCard + 1} (${target.x}, ${target.y})`,
      )
      .join('\n');
    if (
      !window.confirm(
        `Прошить ${firmware.filename}\n` +
          `Модель: ${firmwareModel || 'не указана'}\n` +
          `Выбранные карты:\n${targets}\n\nНе отключайте питание до завершения операции.`,
      )
    ) {
      return;
    }
    onBeforeWrite?.();
    void applyFirmware({
      path,
      filename,
      cabinetIndex,
      targets: selected.map(target => ({
        port: target.port,
        receivingCard: target.receivingCard,
      })),
    })
      .unwrap()
      .then(result => {
        enqueueSnackbar(`Прошивка карт обновлена: ${result.completed}/${result.total}`, {
          variant: 'success',
        });
        setFirmwareConfirmed(false);
        setConfirmed(false);
        setSelectedTargets(new Set());
        setPreview(undefined);
        void inspect({ path, filename })
          .unwrap()
          .then(inspection => setPreview({ topologyKey, inspection }))
          .catch(() => undefined);
      })
      .catch(() => undefined);
  }, [
    onBeforeWrite,
    applyFirmware,
    cabinetIndex,
    enqueueSnackbar,
    filename,
    firmware,
    firmwareModel,
    firmwareConfirmed,
    incompatibleFirmware,
    inspect,
    inspection,
    path,
    selected,
    topologyKey,
  ]);

  return (
    <Stack spacing={1.5}>
      <ConfigurationFile
        filename={cardFilename || filename}
        label={onCardFile ? 'Выбрать RCFGX, NCP или OSCFG' : 'Выбрать NCP'}
        onClick={selectFile}
        disabled={busy}
      />

      {stale && (
        <Alert
          severity="warning"
          action={
            <Button color="inherit" disabled={busy} onClick={() => inspectFile(filename)}>
              Проверить заново
            </Button>
          }
        >
          Топология изменилась. Повторите проверку NCP.
        </Alert>
      )}
      {!cardFilename && operationError && <Alert severity="error">{operationError}</Alert>}
      <TaurusOperationDialog open={inspectionState.isLoading} title="Чтение файла NCP">
        Проверка конфигурации кабинета и приёмных карт…
      </TaurusOperationDialog>
      <TaurusOperationDialog
        open={applyState.isLoading}
        title={
          ncpProgress?.stage === 'uploading'
            ? 'Загрузка NCP в Taurus'
            : 'Запись NCP в приёмные карты'
        }
        progress={ncpPercent}
      >
        {ncpProgress?.stage === 'uploading'
          ? `Передано ${ncpProgress.completed} из ${ncpProgress.total} байт`
          : ncpProgress
            ? `${ncpProgress.port === undefined ? 'Все карты. ' : `Порт ${ncpProgress.port + 1}, карта ${(ncpProgress.receivingCard ?? 0) + 1}. `}Записано ${ncpProgress.completed}/${ncpProgress.total} байт`
            : 'Подготовка NCP…'}
      </TaurusOperationDialog>
      <TaurusOperationDialog
        open={firmwareState.isLoading}
        title="Прошивка приёмных карт"
        progress={firmwareProgress?.overallProgress}
      >
        {firmwareProgress
          ? `Порт ${firmwareProgress.port + 1}, карта ${firmwareProgress.receivingCard + 1}: ${firmwareProgress.fileLabel || 'подготовка'}, файл ${Math.min(firmwareProgress.fileIndex + 1, firmwareProgress.totalFiles || 1)}/${firmwareProgress.totalFiles || '—'}, ${firmwareProgress.fileProgress}% (всего ${Math.round(firmwareProgress.overallProgress)}%)`
          : 'Подготовка прошивки…'}
      </TaurusOperationDialog>

      {inspection && cabinet && (
        <>
          {inspection.cabinets.length > 1 && (
            <FormControl fullWidth size="small">
              <InputLabel id="ncp-cabinet-label">Кабинет из файла</InputLabel>
              <Select
                labelId="ncp-cabinet-label"
                label="Кабинет из файла"
                disabled={busy}
                value={cabinetIndex}
                onChange={event => {
                  const nextCabinetIndex = Number(event.target.value);
                  setCabinetIndex(nextCabinetIndex);
                  setDataGroupOrder(
                    inspection.cabinets[nextCabinetIndex]?.dataGroupMapping?.blocks.map(
                      block => block.index,
                    ) ?? [],
                  );
                  setConfirmed(false);
                  setFirmwareConfirmed(false);
                }}
              >
                {inspection.cabinets.map(item => (
                  <MenuItem value={item.index} key={item.index}>
                    {item.name}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          )}
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {inspection.packageName ?? cabinet.name} ·{' '}
            {cabinet.cardModel ?? 'модель карты не указана'}
            {cabinet.icType ? `, ${cabinet.icType}` : ''}
            {cabinet.refreshRate ? `, ${cabinet.refreshRate} Гц` : ''}
          </Typography>
          {cabinet.dataGroupMapping && cabinet.dataGroupMapping.blocks.length > 0 && (
            <Box component="details" key={cabinetIndex} sx={detailsSx}>
              <summary>Порядок DATA-групп ({cabinet.dataGroupMapping.blocks.length})</summary>
              <Typography variant="body2" color="text.secondary">
                Ёмкость — {cabinet.dataGroupMapping.capacity}
              </Typography>
              <Box sx={{ overflowX: 'auto' }}>
                <Table size="small" aria-label="Порядок DATA-групп" sx={tableSx}>
                  <TableHead>
                    <TableRow>
                      <TableCell>Позиция</TableCell>
                      <TableCell>Источник</TableCell>
                      <TableCell>Логические группы</TableCell>
                      <TableCell align="right">Порядок</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {cabinet.dataGroupMapping.blocks.map((targetBlock, targetIndex) => {
                      const sourceBlock =
                        cabinet.dataGroupMapping?.blocks[
                          dataGroupOrder[targetIndex] ?? targetIndex
                        ];
                      return (
                        <TableRow key={targetBlock.index}>
                          <TableCell>{targetIndex + 1}</TableCell>
                          <TableCell>
                            {sourceBlock
                              ? `DATA${sourceBlock.physicalStart + 1}–DATA${sourceBlock.physicalEnd + 1}`
                              : '—'}
                          </TableCell>
                          <TableCell>
                            {targetBlock.logicalGroups.map(group => group + 1).join(', ')}
                          </TableCell>
                          <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                            <IconButton
                              size="small"
                              aria-label={`Переместить блок ${targetIndex + 1} вверх`}
                              disabled={busy || targetIndex === 0}
                              onClick={() => moveDataGroupBlock(targetIndex, -1)}
                            >
                              <ArrowUpwardIcon fontSize="small" />
                            </IconButton>
                            <IconButton
                              size="small"
                              aria-label={`Переместить блок ${targetIndex + 1} вниз`}
                              disabled={busy || targetIndex === dataGroupOrder.length - 1}
                              onClick={() => moveDataGroupBlock(targetIndex, 1)}
                            >
                              <ArrowDownwardIcon fontSize="small" />
                            </IconButton>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </Box>
            </Box>
          )}
          {dataGroupsReordered && (
            <Stack direction="row" sx={actionSx}>
              <Typography variant="body2">При записи изменится порядок DATA.</Typography>
              <Button startIcon={<SaveAsIcon />} disabled={busy} onClick={saveReorderedNcp}>
                Сохранить новый NCP
              </Button>
            </Stack>
          )}
          {inspection.targets.length ? (
            <Box>
              <Typography component="h3" variant="subtitle1">
                Карты для записи
                {availableTargets.length > 1 &&
                  ` · выбрано ${selected.length} из ${availableTargets.length}`}
              </Typography>
              <Box sx={{ maxHeight: 320, overflow: 'auto' }}>
                <Table stickyHeader size="small" aria-label="Карты для записи" sx={tableSx}>
                  <TableHead>
                    <TableRow>
                      <TableCell padding="checkbox">
                        {availableTargets.length > 1 && (
                          <Checkbox
                            size="small"
                            slotProps={{ input: { 'aria-label': 'Выбрать все доступные карты' } }}
                            checked={selected.length === availableTargets.length}
                            indeterminate={
                              selected.length > 0 && selected.length < availableTargets.length
                            }
                            disabled={busy}
                            onChange={event =>
                              changeSelection(
                                new Set(
                                  event.target.checked
                                    ? availableTargets.map(target =>
                                        targetKey(target.port, target.receivingCard),
                                      )
                                    : [],
                                ),
                              )
                            }
                          />
                        )}
                      </TableCell>
                      <TableCell>Порт</TableCell>
                      <TableCell>Карта</TableCell>
                      <TableCell>Область</TableCell>
                      <TableCell>Модель карты</TableCell>
                      <TableCell>FPGA</TableCell>
                      <TableCell>MCU</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {rows.map(target => {
                      const key = targetKey(target.port, target.receivingCard);
                      const available = isAvailable(target);
                      return (
                        <TableRow key={key} hover selected={available && selectedTargets.has(key)}>
                          <TableCell padding="checkbox">
                            <Checkbox
                              size="small"
                              slotProps={{
                                input: {
                                  'aria-label': `Порт ${target.port + 1}, карта ${target.receivingCard + 1}`,
                                },
                              }}
                              disabled={busy || !available}
                              checked={available && selectedTargets.has(key)}
                              onChange={event => {
                                const next = new Set(selectedTargets);
                                if (event.target.checked) next.add(key);
                                else next.delete(key);
                                changeSelection(next);
                              }}
                            />
                          </TableCell>
                          <TableCell>
                            <Box component="span" sx={{ ...portStripe(target.port), pl: 1 }}>
                              {target.port + 1}
                            </Box>
                          </TableCell>
                          <TableCell>{target.receivingCard + 1}</TableCell>
                          <TableCell>
                            {target.width}×{target.height}{' '}
                            <Box
                              component="span"
                              sx={{ whiteSpace: 'nowrap', color: 'text.secondary' }}
                            >
                              ({target.x}, {target.y})
                            </Box>
                          </TableCell>
                          {available ? (
                            <>
                              <TableCell title={`ID модели ${target.version.modelId}`}>
                                {formatReceivingCardModel(target.version.modelId)}
                              </TableCell>
                              <TableCell>{target.version?.fpgaVersion ?? '—'}</TableCell>
                              <TableCell>{target.version?.mcuVersion ?? '—'}</TableCell>
                            </>
                          ) : (
                            <TableCell colSpan={3} sx={{ color: 'text.secondary' }}>
                              Недоступна
                            </TableCell>
                          )}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </Box>
            </Box>
          ) : (
            <Typography variant="body2" color="text.secondary">
              В топологии нет приёмных карт.
            </Typography>
          )}
          {availableTargets.length > 0 && (
            <Stack direction="row" sx={actionSx}>
              <FormControlLabel
                sx={{ mx: 0 }}
                control={
                  <Checkbox
                    checked={confirmed}
                    disabled={busy || !selected.length}
                    onChange={event => setConfirmed(event.target.checked)}
                  />
                }
                label="Модель кабинета и выбор карт проверены"
              />
              <Button
                variant="contained"
                startIcon={<MemoryIcon />}
                disabled={busy || !selected.length || !confirmed}
                onClick={applyConfiguration}
              >
                Применить NCP
              </Button>
            </Stack>
          )}
          {firmware && (
            <Box component="details" key={firmware.filename} sx={detailsSx}>
              <summary
                title={firmware.modelId !== undefined ? `ID модели ${firmware.modelId}` : undefined}
              >
                Прошивка карт{firmwareModel && ` · ${firmwareModel}`}
              </summary>
              <Stack spacing={1}>
                <Typography variant="body2">
                  {firmware.filename}
                  {firmware.version && ` · версия манифеста ${firmware.version}`}
                </Typography>
                {firmware.files.length > 0 && (
                  <Box component="ul" sx={{ pl: 2.5, typography: 'body2' }}>
                    {firmware.files.map(file => (
                      <li key={file.filename}>
                        {file.label} · {file.filename}
                        {file.version && ` · версия в манифесте ${file.version}`}
                      </li>
                    ))}
                  </Box>
                )}
                {incompatibleFirmware ? (
                  <Alert severity="warning">
                    {firmware.modelId === undefined
                      ? 'В прошивке нет ID модели. Проверить совместимость невозможно.'
                      : `Прошивка для ${firmwareModel} не подходит для следующих карт:`}
                    <Box sx={{ whiteSpace: 'pre-line' }}>
                      {describeTargets(incompatibleTargets)}
                    </Box>
                  </Alert>
                ) : (
                  availableTargets.length > 0 && (
                    <Stack direction="row" sx={actionSx}>
                      <FormControlLabel
                        sx={{ mx: 0 }}
                        control={
                          <Checkbox
                            checked={firmwareConfirmed}
                            disabled={busy || !selected.length}
                            onChange={event => setFirmwareConfirmed(event.target.checked)}
                          />
                        }
                        label="Модель карт проверена, питание стабильно"
                      />
                      <Button
                        variant="contained"
                        color="error"
                        startIcon={<SystemUpdateAltIcon />}
                        disabled={busy || !selected.length || !firmwareConfirmed}
                        onClick={applyFirmwareUpdate}
                      >
                        Прошить карты
                      </Button>
                    </Stack>
                  )
                )}
              </Stack>
            </Box>
          )}
        </>
      )}
    </Stack>
  );
};

export default memo(TaurusNcpConfiguration);
