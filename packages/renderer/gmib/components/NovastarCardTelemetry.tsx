import RefreshIcon from '@mui/icons-material/Refresh';
import { Alert, LinearProgress, Stack, Typography } from '@mui/material';
import React from 'react';

import { type CabinetInfo, NovastarSelector } from '/@common/helpers';

import { ConfigurationSection } from './ConfigurationSection';
import NovastarCardGrid from './NovastarCardGrid';

type Props = {
  screens: [string, CabinetInfo[]][];
  selectors: Set<NovastarSelector>;
  loading?: boolean;
  failed?: boolean;
  ready: boolean;
  taurus: boolean;
  diagnostics?: {
    disabled: boolean;
    onSelect: (card: CabinetInfo) => void;
    isSelected: (card: CabinetInfo) => boolean;
    actionLabel?: (card: CabinetInfo) => string | undefined;
    details: (card: CabinetInfo) => React.ReactNode;
    help: React.ReactNode;
    summary: React.ReactNode;
  };
};

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

function readings(c: CabinetInfo, selectors: Set<NovastarSelector>) {
  const values: string[] = [];
  if (selectors.has(NovastarSelector.Temperature) && c.temperature != null)
    values.push(`${number.format(c.temperature)} °C`);
  if (selectors.has(NovastarSelector.Voltage) && c.voltage != null)
    values.push(`${number.format(c.voltage)} В`);
  return values;
}

function versions(c: CabinetInfo, selectors: Set<NovastarSelector>) {
  const values: string[] = [];
  if (selectors.has(NovastarSelector.MCU_Version) && c.mcuVersion)
    values.push(`MCU ${c.mcuVersion}`);
  if (selectors.has(NovastarSelector.FPGA_Version) && c.fpgaVersion)
    values.push(`FPGA ${c.fpgaVersion}`);
  return values;
}

function classicReadings(c: CabinetInfo): CabinetInfo {
  const temperature = c.status?.tempInfoInScanCard;
  const voltage = c.status?.voltageInfoInScanCard;
  return {
    ...c,
    working: Boolean(c.status || c.mcuVersion != null || c.fpgaVersion != null),
    temperature: temperature?.IsValid ? temperature.Value : null,
    voltage: voltage?.IsValid ? voltage.Value : null,
  };
}

export default function NovastarCardTelemetry({
  screens: input,
  selectors,
  loading,
  failed,
  ready,
  taurus,
  diagnostics,
}: Props) {
  const screens = taurus
    ? input
    : input.map(([id, items]): [string, CabinetInfo[]] => [id, items.map(classicReadings)]);
  const cards = screens.flatMap(([, items]) => items);
  const known = cards.length > 0 && cards.every(c => c.working != null);
  return (
    <ConfigurationSection
      title="Приёмные карты"
      action={
        diagnostics
          ? diagnostics.summary
          : ready &&
            known &&
            !loading &&
            !failed && (
              <Typography variant="body2">
                На связи {cards.filter(c => c.working).length} из {cards.length}
              </Typography>
            )
      }
      help={
        diagnostics?.help ?? (cards.length > 0 && <p>После смены параметров повторите опрос.</p>)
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
              <NovastarCardGrid
                cards={items}
                onSelect={diagnostics?.onSelect}
                isSelected={diagnostics?.isSelected}
                actionLabel={diagnostics?.actionLabel}
                disabled={diagnostics?.disabled}
              >
                {card => {
                  const values = readings(card, selectors);
                  const firmware = versions(card, selectors);
                  return (
                    <>
                      {values.map(value => (
                        <span key={value}>{value}</span>
                      ))}
                      {diagnostics
                        ? diagnostics.details(card)
                        : card.working === false
                          ? 'Нет ответа'
                          : !values.length &&
                            !firmware.length &&
                            (card.working ? 'На связи' : 'Нет данных')}
                      {firmware.map(value => (
                        <span key={value}>{value}</span>
                      ))}
                    </>
                  );
                }}
              </NovastarCardGrid>
            </Stack>
          ))}
        </>
      )}
    </ConfigurationSection>
  );
}
