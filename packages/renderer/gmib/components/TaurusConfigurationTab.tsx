import GridIcon from '@mui/icons-material/GridView';
import RestoreIcon from '@mui/icons-material/Restore';
import SaveAltIcon from '@mui/icons-material/SaveAlt';
import { Alert, Box, Button, Checkbox, FormControlLabel, Stack } from '@mui/material';
import { useSnackbar } from 'notistack';
import React, { memo, useCallback, useEffect, useRef, useState } from 'react';

import {
  useApplyTaurusScreenConfigurationMutation,
  useGetTaurusScreenConfigurationQuery,
  useInspectTaurusScreenConfigurationMutation,
  useRestoreTaurusScreenConfigurationMutation,
} from '../api/novastar';

import type { Novastar } from '/@common/novastar';
import type { TaurusScreenConfiguration } from '/@common/taurusConfiguration';

import { ConfigurationFile, ConfigurationSection } from './ConfigurationSection';
import TopologyPreview, { TopologyTable, type TopologyView } from './TopologyPreview';
import TaurusNcpConfiguration from './TaurusNcpConfiguration';
import TaurusCalibration from './TaurusCalibration';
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

const topologyView = ({ screens }: TaurusScreenConfiguration): TopologyView => ({
  screens: screens.map(({ id, offset, size, receivingCards }) => ({
    ...size,
    id,
    offset,
    cards: receivingCards.length,
    ports: [...new Set(receivingCards.map(card => card.port))].sort((a, b) => a - b),
    cabinets: receivingCards.map(({ connection, port, x, y, width, height }) => ({
      sender: 0,
      port,
      receivingCard: connection,
      x,
      y,
      width,
      height,
    })),
  })),
});

const TaurusConfigurationTab: React.FC<{
  device: Novastar | undefined;
  selected?: boolean;
}> = ({ device, selected = false }) => {
  const path = device?.path ?? '';
  const authenticated = Boolean(device?.taurus?.authenticated);
  const passwordRequired = Boolean(device?.taurus?.passwordRequired);
  const { enqueueSnackbar } = useSnackbar();
  const [showLayout, setShowLayout] = useState(false);
  const [filename, setFilename] = useState('');
  const [confirmed, setConfirmed] = useState(false);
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
    setConfirmed(false);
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
    setConfirmed(false);
    void inspect({ path, filename: selectedFile })
      .unwrap()
      .catch(() => undefined);
  }, [inspect, path]);

  const applyConfiguration = useCallback(() => {
    if (!path || !filename || !inspection) return;
    if (!window.confirm(`Заменить топологию Taurus на ${totalSize(inspection.target)}?`)) return;
    void apply({ path, filename })
      .unwrap()
      .then(() => {
        enqueueSnackbar('Конфигурация экрана Taurus записана и проверена', {
          variant: 'success',
        });
        resetInspection();
        setFilename('');
        setConfirmed(false);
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
        setConfirmed(false);
        enqueueSnackbar('Предыдущая топология Taurus восстановлена', { variant: 'success' });
      })
      .catch(() => undefined);
  }, [enqueueSnackbar, path, restore, resetInspection]);

  if (selected && !authenticated && passwordRequired) {
    return <Alert severity="info">Сначала войдите в Taurus на вкладке «Свойства».</Alert>;
  }

  const topologyKey = JSON.stringify(state?.current);
  const current = state?.current && topologyView(state.current);
  const hasCards = current?.screens.some(screen => screen.cards > 0);
  const target = inspection && topologyView(inspection.target);
  const operationError =
    errorMessage(stateError) ??
    errorMessage(inspectionState.error) ??
    errorMessage(applyState.error) ??
    errorMessage(restoreState.error);
  const cardsDisabled = busy || !state || Boolean(stateError || device?.isBusy);
  const warningsConfirmed = !inspection?.warnings.length || confirmed;

  return (
    <Stack spacing={2.5} sx={{ pb: 2, display: selected ? 'flex' : 'none' }}>
      {!authenticated && <Alert severity="info">Переподключение к Taurus…</Alert>}
      <ConfigurationSection
        title="Топология"
        action={
          hasCards &&
          !target && (
            <Button
              size="small"
              startIcon={<GridIcon />}
              aria-expanded={showLayout}
              onClick={() => setShowLayout(!showLayout)}
            >
              {showLayout ? 'Скрыть схему' : 'Схема'}
            </Button>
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
        {inspection?.warnings.map(warning => {
          const prefix = 'Текущая топология будет заменена. Отличия: ';
          if (!warning.startsWith(prefix))
            return (
              <Alert severity="warning" key={warning}>
                {warning}
              </Alert>
            );
          return (
            <Box
              component="details"
              key={warning}
              sx={{ typography: 'body2', '& summary': { cursor: 'pointer' } }}
            >
              <summary>Отличия параметров SCR</summary>
              <Box
                component="ul"
                sx={{ maxHeight: 160, overflow: 'auto', overflowWrap: 'anywhere', pl: 3, my: 1 }}
              >
                {warning
                  .slice(prefix.length)
                  .split('; ')
                  .map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
              </Box>
            </Box>
          );
        })}
        {Boolean(inspection?.warnings.length) && (
          <FormControlLabel
            control={
              <Checkbox
                checked={confirmed}
                disabled={busy}
                onChange={event => setConfirmed(event.target.checked)}
              />
            }
            label="Размеры, карты и порядок подключения проверены"
          />
        )}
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
                Восстановить предыдущую схему
              </Button>
            )}
            {inspection && (
              <Button
                variant="contained"
                startIcon={<SaveAltIcon />}
                disabled={busy || !warningsConfirmed || device?.isBusy}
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
          <>
            <p>
              Выберите NCP с параметрами кабинета, затем отметьте карты. Сверьте модель и версию
              перед записью.
            </p>
            <p>
              Прошивка из NCP устанавливается отдельно. Восстановление схемы не отменяет запись в
              карты.
            </p>
          </>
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
      {hasCards && (
        <TaurusCalibration
          key={`${path}:${topologyKey}`}
          path={path}
          configuration={state?.current}
          disabled={cardsDisabled}
          progress={device?.taurus?.calibrationProgress}
        />
      )}
    </Stack>
  );
};

export default memo(TaurusConfigurationTab);
