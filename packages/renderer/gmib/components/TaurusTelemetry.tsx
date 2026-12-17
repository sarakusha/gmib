import RefreshIcon from '@mui/icons-material/Refresh';
import { Alert, Box, LinearProgress, Stack, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import React from 'react';

import { type CabinetInfo, NovastarSelector } from '/@common/helpers';

import { ConfigurationSection } from './ConfigurationSection';
import { portColor, portStripe } from './novastarPort';

type Props = {
  screens: [string, CabinetInfo[]][];
  selectors: Set<NovastarSelector>;
  loading?: boolean;
  failed?: boolean;
  ready: boolean;
};

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

function readings(c: CabinetInfo, selectors: Set<NovastarSelector>) {
  const values: string[] = [];
  if (selectors.has(NovastarSelector.Temperature) && c.temperature != null)
    values.push(`${number.format(c.temperature)} °C`);
  if (selectors.has(NovastarSelector.Voltage) && c.voltage != null)
    values.push(`${number.format(c.voltage)} В`);
  if (selectors.has(NovastarSelector.MCU_Version) && c.mcuVersion)
    values.push(`MCU ${c.mcuVersion}`);
  if (selectors.has(NovastarSelector.FPGA_Version) && c.fpgaVersion)
    values.push(`FPGA ${c.fpgaVersion}`);
  return values;
}

function CardGrid({
  cards,
  selectors,
}: {
  cards: CabinetInfo[];
  selectors: Set<NovastarSelector>;
}) {
  // Some devices omit grid coordinates. Keep every address visible in that case.
  const positioned = new Set(cards.map(c => `${c.column}:${c.row}`)).size === cards.length;
  const columns = positioned ? Math.max(...cards.map(c => c.column)) + 1 : 0;
  return (
    <Box sx={{ overflowX: 'auto' }}>
      <Box
        sx={{
          display: 'grid',
          gap: 0.75,
          gridTemplateColumns: positioned
            ? `repeat(${columns}, minmax(152px, 1fr))`
            : 'repeat(auto-fit, minmax(152px,1fr))',
        }}
      >
        {cards.map(c => {
          const values = readings(c, selectors);
          const offline = c.working === false;
          const address = `Порт ${c.port + 1} · Карта ${c.card + 1}`;
          return (
            <Box
              key={`${c.sender}:${c.port}:${c.card}`}
              role="group"
              aria-label={address}
              title={`X ${c.left}, Y ${c.top}`}
              sx={{
                ...(positioned && { gridColumn: c.column + 1, gridRow: c.row + 1 }),
                bgcolor: theme =>
                  alpha(portColor(c.port, c.sender), theme.palette.mode === 'dark' ? 0.25 : 0.09),
                ...portStripe(c.port, c.sender),
                px: 1.5,
                py: 1,
                color: offline ? 'text.secondary' : 'text.primary',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <Typography variant="subtitle2">{address}</Typography>
              <Stack
                direction="row"
                useFlexGap
                sx={{
                  flexWrap: 'wrap',
                  columnGap: 1.5,
                  typography: 'body2',
                  overflowWrap: 'anywhere',
                }}
              >
                {values.map(value => (
                  <span key={value}>{value}</span>
                ))}
                {offline ? 'Нет ответа' : !values.length && (c.working ? 'На связи' : 'Нет данных')}
              </Stack>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

export default function TaurusTelemetry({ screens, selectors, loading, failed, ready }: Props) {
  const cards = screens.flatMap(([, items]) => items);
  const known = cards.length > 0 && cards.every(c => c.working != null);
  return (
    <ConfigurationSection
      title="Приёмные карты"
      action={
        ready &&
        known &&
        !loading &&
        !failed && (
          <Typography variant="body2">
            На связи {cards.filter(c => c.working).length} из {cards.length}
          </Typography>
        )
      }
      help={
        <>
          <p>Положение карт соответствует схеме экрана. Цвет полосы обозначает порт.</p>
          <p>
            Показания относятся к последнему опросу. Выберите параметры на панели инструментов и
            повторите опрос.
          </p>
        </>
      }
    >
      {!ready ? (
        <Alert severity="info">Войдите в Taurus на вкладке «Свойства».</Alert>
      ) : (
        <>
          {loading && <LinearProgress aria-label="Опрос карт" />}
          {failed && !loading && <Alert severity="error">Не удалось запустить опрос карт.</Alert>}
          {!loading && !failed && !cards.length && (
            <Typography variant="body2" color="text.secondary">
              Для опроса карт нажмите{' '}
              <RefreshIcon
                aria-label="Запустить опрос модулей"
                fontSize="small"
                sx={{ verticalAlign: 'middle' }}
              />{' '}
              на панели инструментов.
            </Typography>
          )}
          {screens.map(([screen, items]) => (
            <Stack key={screen} spacing={1}>
              {screens.length > 1 && (
                <Typography variant="subtitle2">Экран {Number(screen) + 1}</Typography>
              )}
              <CardGrid cards={items} selectors={selectors} />
            </Stack>
          ))}
        </>
      )}
    </ConfigurationSection>
  );
}
