import GridIcon from '@mui/icons-material/GridView';
import RestoreIcon from '@mui/icons-material/Restore';
import SaveAltIcon from '@mui/icons-material/SaveAlt';
import { Alert, Button, Stack } from '@mui/material';
import { useSnackbar } from 'notistack';
import React, { memo, useCallback, useEffect, useRef, useState } from 'react';

import {
  useApplyTaurusScreenConfigurationMutation,
  useGetTaurusScreenConfigurationQuery,
  useInspectTaurusScreenConfigurationMutation,
  useRestoreTaurusScreenConfigurationMutation,
} from '../api/novastar';

import type { Novastar } from '/@common/novastar';
import { type TaurusScreenConfiguration, taurusTopologyView } from '/@common/taurusConfiguration';

import {
  ConfigurationAction,
  ConfigurationFile,
  ConfigurationSection,
} from './ConfigurationSection';
import TopologyPreview, { TopologyTable, TopologyWarning } from './TopologyPreview';
import TaurusNcpConfiguration from './TaurusNcpConfiguration';
import TaurusOperationDialog from './TaurusOperationDialog';

const errorMessage = (error: unknown): string | undefined => {
  if (!error) return undefined;
  if (typeof error === 'object' && error !== null && 'data' in error) {
    const { data } = error as { data?: unknown };
    if (typeof data === 'string') return data;
    if (data && typeof data === 'object' && 'error' in data) return String(data.error);
  }
  return error instanceof Error ? error.message : 'Неизвестная ошибка';
};

const totalSize = (configuration?: TaurusScreenConfiguration): string => {
  if (!configuration?.screens.length) return '—';
  const width = Math.max(
    ...configuration.screens.map(screen => screen.offset.x + screen.size.width),
  );
  const height = Math.max(
    ...configuration.screens.map(screen => screen.offset.y + screen.size.height),
  );
  return `${width}×${height}`;
};

const TaurusConfigurationTab: React.FC<{
  device: Pick<Novastar, 'path' | 'taurus' | 'isBusy'> | undefined;
  selected?: boolean;
}> = ({ device, selected = false }) => {
  const path = device?.path ?? '';
  const authenticated = Boolean(device?.taurus?.authenticated);
  const passwordRequired = Boolean(device?.taurus?.passwordRequired);
  const { enqueueSnackbar } = useSnackbar();
  const [showLayout, setShowLayout] = useState(false);
  const [filename, setFilename] = useState('');
  const {
    data: state,
    error: stateError,
    isFetching,
  } = useGetTaurusScreenConfigurationQuery(path, {
    skip: !selected || !path || !authenticated,
  });
  const [inspect, inspectionState] = useInspectTaurusScreenConfigurationMutation();
  const [apply, applyState] = useApplyTaurusScreenConfigurationMutation();
  const [restore, restoreState] = useRestoreTaurusScreenConfigurationMutation();
  const inspection = inspectionState.data;
  const resetInspection = inspectionState.reset;
  const previousPath = useRef<string | undefined>(undefined);
  const busy =
    !authenticated ||
    isFetching ||
    inspectionState.isLoading ||
    applyState.isLoading ||
    restoreState.isLoading;

  useEffect(() => {
    if (previousPath.current === path) return;
    previousPath.current = path;
    setShowLayout(false);
    setFilename('');
    resetInspection();
  }, [path, resetInspection]);

  const selectFile = useCallback(() => {
    const [selectedFile] =
      window.dialogs.showOpenDialogSync({
        title: 'Выбор конфигурации экрана NovaLCT',
        filters: [{ name: 'NovaLCT screen configuration', extensions: ['scr'] }],
        properties: ['openFile'],
      }) ?? [];
    if (!selectedFile || !path) return;
    setFilename(selectedFile);
    void inspect({ path, filename: selectedFile })
      .unwrap()
      .catch(() => undefined);
  }, [inspect, path]);

  const applyConfiguration = useCallback(() => {
    if (!path || !filename || !inspection) return;
    const warnings = inspection.warnings.map(warning => {
      const differences = warning.split('; ');
      return differences.length > 3
        ? `${differences.slice(0, 3).join('; ')}… Ещё отличий: ${differences.length - 3}.`
        : warning;
    });
    const message = [
      `Применить SCR и заменить топологию Taurus на ${totalSize(inspection.target)}?`,
      ...warnings,
    ].join('\n\n');
    if (!window.confirm(message)) return;
    void apply({ path, filename })
      .unwrap()
      .then(() => {
        enqueueSnackbar('Конфигурация экрана Taurus записана и проверена', {
          variant: 'success',
        });
        resetInspection();
        setFilename('');
      })
      .catch(() => undefined);
  }, [apply, enqueueSnackbar, filename, inspection, path, resetInspection]);

  const restoreConfiguration = useCallback(() => {
    if (!path || !window.confirm('Восстановить топологию, сохранённую перед последней записью?')) {
      return;
    }
    void restore(path)
      .unwrap()
      .then(() => {
        resetInspection();
        setFilename('');
        enqueueSnackbar('Предыдущая топология Taurus восстановлена', { variant: 'success' });
      })
      .catch(() => undefined);
  }, [enqueueSnackbar, path, restore, resetInspection]);

  if (selected && !authenticated && passwordRequired) {
    return <Alert severity="info">Сначала войдите в Taurus на вкладке «Свойства».</Alert>;
  }

  const topologyKey = JSON.stringify(state?.current);
  const current = state?.current && taurusTopologyView(state.current);
  const hasCards = current?.screens.some(screen => screen.cards > 0);
  const target = inspection && taurusTopologyView(inspection.target);
  const operationError =
    errorMessage(stateError) ??
    errorMessage(inspectionState.error) ??
    errorMessage(applyState.error) ??
    errorMessage(restoreState.error);
  const cardsDisabled = busy || !state || Boolean(stateError || device?.isBusy);

  return (
    <Stack spacing={2.5} sx={{ pb: 2, display: selected ? 'flex' : 'none' }}>
      {!authenticated && <Alert severity="info">Переподключение к Taurus…</Alert>}
      <ConfigurationSection
        title="Топология"
        action={
          hasCards &&
          !target && (
            <ConfigurationAction
              label={showLayout ? 'Скрыть схему' : 'Схема'}
              expanded={showLayout}
              onClick={() => setShowLayout(!showLayout)}
            >
              <GridIcon fontSize="small" />
            </ConfigurationAction>
          )
        }
      >
        {operationError && <Alert severity="error">{operationError}</Alert>}
        <TaurusOperationDialog open={isFetching} title="Чтение конфигурации Taurus">
          Получение текущей топологии экрана…
        </TaurusOperationDialog>
        <TaurusOperationDialog open={inspectionState.isLoading} title="Чтение файла SCR">
          Проверка топологии экрана…
        </TaurusOperationDialog>
        <TaurusOperationDialog open={applyState.isLoading} title="Запись топологии SCR">
          Не отключайте питание до завершения операции.
        </TaurusOperationDialog>
        <TaurusOperationDialog open={restoreState.isLoading} title="Восстановление топологии SCR">
          Не отключайте питание до завершения операции.
        </TaurusOperationDialog>

        {current && (
          <TopologyTable
            title="Текущая топология"
            heading={target ? 'Текущая' : null}
            topology={current}
          />
        )}
        {current && showLayout && !target && <TopologyPreview current={current} />}
        <ConfigurationFile
          heading={inspection && `Из SCR · v${inspection.scrVersion}`}
          label="Выбрать SCR"
          filename={filename}
          disabled={busy}
          onClick={selectFile}
        />
        {target && <TopologyTable title="Топология из SCR" heading={null} topology={target} />}
        {target && current && <TopologyPreview current={current} target={target} />}
        {inspection?.warnings.map(warning => (
          <TopologyWarning key={warning} warning={warning} />
        ))}
        {(state?.backupAvailable || inspection) && (
          <Stack
            direction="row"
            spacing={1}
            useFlexGap
            sx={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}
          >
            {state?.backupAvailable && (
              <Button
                startIcon={<RestoreIcon />}
                disabled={busy || device?.isBusy}
                onClick={restoreConfiguration}
              >
                Восстановить исходную схему
              </Button>
            )}
            {inspection && (
              <Button
                variant="contained"
                startIcon={<SaveAltIcon />}
                disabled={busy || device?.isBusy}
                onClick={applyConfiguration}
              >
                Применить SCR
              </Button>
            )}
          </Stack>
        )}
      </ConfigurationSection>
      <ConfigurationSection
        title="Приёмные карты"
        help={
          <p>
            Прошивка из NCP устанавливается отдельно. Восстановление схемы не отменяет запись в
            карты.
          </p>
        }
      >
        <TaurusNcpConfiguration
          key={path}
          topologyKey={topologyKey}
          path={path}
          disabled={cardsDisabled}
          firmwareProgress={device?.taurus?.firmwareProgress}
          ncpProgress={device?.taurus?.ncpProgress}
        />
      </ConfigurationSection>
    </Stack>
  );
};

export default memo(TaurusConfigurationTab);
