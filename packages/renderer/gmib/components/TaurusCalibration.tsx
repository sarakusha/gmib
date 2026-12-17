import SaveAltIcon from '@mui/icons-material/SaveAlt';
import { Alert, Box, Button, Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';
import React, { useMemo, useState } from 'react';

import {
  useApplyTaurusCalibrationMutation,
  useInspectTaurusCalibrationMutation,
} from '../api/novastar';

import type { TaurusCalibrationProgress } from '/@common/taurusConfiguration';
import type { ClassicCardTarget } from '/@common/classicReceivingCard';

import { ConfigurationSection } from './ConfigurationSection';
import ReceivingCardSelection, { receivingCardSelectionKey } from './ReceivingCardSelection';
import TaurusOperationDialog from './TaurusOperationDialog';

const errorText = (error: unknown): string | undefined => {
  if (!error) return undefined;
  if (typeof error === 'object' && 'data' in error) return String(error.data);
  return error instanceof Error ? error.message : 'Не удалось выполнить операцию';
};

const stageText = {
  checking: 'Проверка плат',
  loading: 'Загрузка с плат',
  saving: 'Сохранение в картах',
};

const TaurusCalibration: React.FC<{
  path: string;
  addresses: ClassicCardTarget[];
  disabled: boolean;
  progress?: TaurusCalibrationProgress;
}> = ({ path, addresses, disabled, progress }) => {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allowPartial, setAllowPartial] = useState(false);
  const [inspect, inspection] = useInspectTaurusCalibrationMutation();
  const [apply, operation] = useApplyTaurusCalibrationMutation();
  const cards = useMemo(
    () => [...new Map(addresses.map(card => [receivingCardSelectionKey(card), card])).values()],
    [addresses],
  );
  const targets = cards
    .filter(card => selected.has(receivingCardSelectionKey(card)))
    .map(({ port, receivingCard }) => ({ port, receivingCard }));
  const busy = disabled || inspection.isLoading || operation.isLoading;
  const result = operation.data ?? inspection.data;
  const error = errorText(operation.error) ?? errorText(inspection.error);
  const reset = () => {
    inspection.reset();
    operation.reset();
    setAllowPartial(false);
  };
  const missing = inspection.data?.cards.some(card => card.modules.some(module => !module.present));
  const hasModules =
    targets.length > 0 &&
    targets.every(target =>
      inspection.data?.cards.some(
        card =>
          card.port === target.port &&
          card.receivingCard === target.receivingCard &&
          card.modules.some(module => module.present),
      ),
    );
  const progressPercent = progress?.total ? (progress.completed / progress.total) * 100 : undefined;

  return (
    <ConfigurationSection
      title="Коррекция с плат"
      help={
        <>
          {cards.length > 1 && <p>«Все карты» — все адреса из схемы, включая отключённые карты.</p>}
          <p>
            Перед загрузкой примените подходящий NCP. Коррекция в картах будет заменена, данные на
            платах сохранятся.
          </p>
        </>
      }
      action={
        cards.length > 1 && (
          <Typography variant="body2" color="text.secondary">
            Выбрано {targets.length} из {cards.length}
          </Typography>
        )
      }
    >
      <ReceivingCardSelection
        targets={cards}
        selected={selected}
        onChange={selection => {
          setSelected(selection);
          reset();
        }}
        disabled={busy}
        selectByPort
      />
      <Stack direction="row">
        <Button
          sx={{ ml: 'auto' }}
          variant="outlined"
          disabled={busy || !targets.length}
          onClick={() => {
            operation.reset();
            setAllowPartial(false);
            void inspect({ path, targets })
              .unwrap()
              .catch(() => undefined);
          }}
        >
          Проверить платы
        </Button>
      </Stack>
      {result?.cards.map(card => {
        const found = card.modules.filter(module => module.present);
        return (
          <Box
            component="details"
            key={`${card.port}:${card.receivingCard}`}
            sx={{ typography: 'body2', '& summary': { cursor: 'pointer' } }}
          >
            <summary>
              Порт {card.port + 1}, карта {card.receivingCard + 1} · найдено плат {found.length} из{' '}
              {card.modules.length}
            </summary>
            <Box component="ul" sx={{ maxHeight: 180, overflow: 'auto', my: 1, pl: 3 }}>
              {card.modules.map(module => (
                <li key={module.index}>
                  Модуль {module.index + 1} ·{' '}
                  {module.present
                    ? `${module.width}×${module.height} (${module.x}, ${module.y})`
                    : 'память не найдена'}
                </li>
              ))}
            </Box>
          </Box>
        );
      })}
      {inspection.data && !hasModules && (
        <Alert severity="warning">
          Не у всех выбранных карт найдена память плат. Проверьте подключение и выбор карт.
        </Alert>
      )}
      {missing && hasModules && !operation.data && (
        <FormControlLabel
          control={
            <Checkbox
              checked={allowPartial}
              disabled={busy}
              onChange={event => setAllowPartial(event.target.checked)}
            />
          }
          label="Загрузить с неполного набора плат. Коррекция всего кабинета не гарантируется."
        />
      )}
      <TaurusOperationDialog open={inspection.isLoading} title="Проверка плат индикации">
        Чтение структуры модулей и доступности таблиц коррекции…
      </TaurusOperationDialog>
      <TaurusOperationDialog
        open={operation.isLoading}
        title={progress ? stageText[progress.stage] : 'Загрузка коррекции'}
        progress={progressPercent}
      >
        {progress
          ? `Порт ${progress.target.port + 1}, карта ${progress.target.receivingCard + 1}. Завершено ${progress.completed}/${progress.total}`
          : 'Подготовка…'}
      </TaurusOperationDialog>
      {error && <Alert severity="error">{error}</Alert>}
      {operation.data && (
        <Alert severity="success">
          Сохранено в принимающих картах: {operation.data.completed}/{operation.data.total}.
          Проверьте изображение на подключённых платах.
        </Alert>
      )}
      {hasModules && !operation.data && (
        <Button
          sx={{ alignSelf: 'flex-end' }}
          variant="contained"
          startIcon={<SaveAltIcon />}
          disabled={busy || Boolean(missing && !allowPartial)}
          onClick={() => {
            if (
              !window.confirm(
                `Загрузить коррекцию с плат и заменить сохранённые коэффициенты в выбранных принимающих картах (${targets.length})?${allowPartial ? '\nПодключён неполный набор плат.' : ''}\nНе отключайте питание до завершения.`,
              )
            )
              return;
            void apply({ path, targets, allowPartial })
              .unwrap()
              .catch(() => undefined);
          }}
        >
          Загрузить с плат и сохранить
        </Button>
      )}
    </ConfigurationSection>
  );
};

export default TaurusCalibration;
