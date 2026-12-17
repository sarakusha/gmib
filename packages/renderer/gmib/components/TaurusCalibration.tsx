import SaveAltIcon from '@mui/icons-material/SaveAlt';
import { Alert, Box, Button, Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';
import React, { useMemo, useState } from 'react';

import {
  useApplyTaurusCalibrationMutation,
  useInspectTaurusCalibrationMutation,
} from '../api/novastar';

import type {
  TaurusCalibrationProgress,
  TaurusScreenConfiguration,
} from '/@common/taurusConfiguration';

import { ConfigurationSection } from './ConfigurationSection';
import { portStripe } from './novastarPort';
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
  configuration?: TaurusScreenConfiguration;
  disabled: boolean;
  progress?: TaurusCalibrationProgress;
}> = ({ path, configuration, disabled, progress }) => {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allowPartial, setAllowPartial] = useState(false);
  const [inspect, inspection] = useInspectTaurusCalibrationMutation();
  const [apply, operation] = useApplyTaurusCalibrationMutation();
  const cards = useMemo(
    () => [
      ...new Map(
        (configuration?.screens.flatMap(screen => screen.receivingCards) ?? []).map(card => [
          `${card.port}:${card.connection}`,
          { port: card.port, receivingCard: card.connection },
        ]),
      ).entries(),
    ],
    [configuration],
  );
  const { ports, columns } = useMemo(() => {
    const rows = new Map<number, typeof cards>();
    for (const entry of cards) {
      const { port } = entry[1];
      if (!rows.has(port)) rows.set(port, []);
      rows.get(port)!.push(entry);
    }
    for (const row of rows.values()) row.sort((a, b) => a[1].receivingCard - b[1].receivingCard);
    const indices = [...new Set(cards.map(([, card]) => card.receivingCard))].sort((a, b) => a - b);
    return {
      ports: [...rows].sort(([a], [b]) => a - b),
      columns: new Map(indices.map((id, i) => [id, i + 2])),
    };
  }, [cards]);
  const targets = cards.filter(([key]) => selected.has(key)).map(([, card]) => card);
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
          <p>
            Карты указаны по схеме экрана. Отметьте подключённые карты и нажмите «Проверить платы».
          </p>
          <p>
            Перед загрузкой примените подходящий NCP. Обычные коэффициенты из памяти плат индикации
            заменят коррекцию в приёмных картах. Сами платы не изменятся.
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
      <Box sx={{ overflowX: 'auto', scrollPaddingInlineStart: 80 }}>
        <Stack spacing={0.5} sx={{ width: 'max-content', minWidth: '100%' }}>
          {ports.map(([port, row]) => (
            <Box
              key={port}
              role="group"
              aria-label={`Порт ${port + 1}`}
              sx={{
                display: 'grid',
                gridTemplateColumns: `80px repeat(${columns.size}, 100px)`,
                alignItems: 'start',
              }}
            >
              <Typography
                variant="subtitle2"
                sx={{
                  ...portStripe(port),
                  pl: 1,
                  lineHeight: '36px',
                  position: 'sticky',
                  left: 0,
                  zIndex: 1,
                  bgcolor: 'background.paper',
                }}
              >
                Порт {port + 1}
              </Typography>
              {row.map(([key, card]) => (
                <FormControlLabel
                  key={key}
                  sx={{
                    gridColumn: columns.get(card.receivingCard),
                    m: 0,
                    whiteSpace: 'nowrap',
                    minHeight: 36,
                    '& .MuiFormControlLabel-label': { typography: 'body2' },
                  }}
                  label={`Карта ${card.receivingCard + 1}`}
                  control={
                    <Checkbox
                      size="small"
                      sx={{ p: 0.75 }}
                      checked={selected.has(key)}
                      disabled={busy}
                      slotProps={{
                        input: {
                          'aria-label': `Порт ${port + 1}, карта ${card.receivingCard + 1}`,
                        },
                      }}
                      onChange={event => {
                        const next = new Set(selected);
                        if (event.target.checked) next.add(key);
                        else next.delete(key);
                        setSelected(next);
                        reset();
                      }}
                    />
                  }
                />
              ))}
            </Box>
          ))}
        </Stack>
      </Box>
      <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
        {cards.length > 1 && (
          <FormControlLabel
            sx={{ m: 0, '& .MuiFormControlLabel-label': { typography: 'body2' } }}
            label="Все карты"
            control={
              <Checkbox
                size="small"
                sx={{ p: 0.75 }}
                checked={targets.length === cards.length}
                indeterminate={targets.length > 0 && targets.length < cards.length}
                disabled={busy}
                onChange={event => {
                  setSelected(new Set(event.target.checked ? cards.map(([key]) => key) : []));
                  reset();
                }}
              />
            }
          />
        )}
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
