import RefreshIcon from '@mui/icons-material/Refresh';
import { Alert, LinearProgress, Stack, Typography } from '@mui/material';
import React from 'react';

import { type CabinetInfo, NovastarSelector } from '/@common/helpers';
import { cabinetAddress } from '/@common/novastarPoll';
import { describeReceivingCardModel } from '/@common/receivingCardModel';

import { ConfigurationSection } from './ConfigurationSection';
import NovastarCardGrid from './NovastarCardGrid';

type Cell = CabinetInfo & { pending?: boolean };
type Props = {
  screens: [string, Cell[]][];
  progress?: { current?: string; done: number; total: number };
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

function classicReadings(c: Cell): Cell {
  if (c.pending) return c;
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
  progress,
  selectors,
  loading,
  failed,
  ready,
  taurus,
  diagnostics,
}: Props) {
  const screens = taurus
    ? input
    : input.map(([id, items]): [string, Cell[]] => [id, items.map(classicReadings)]);
  const cards = screens.flatMap(([, items]) => items);
  const known = cards.length > 0 && cards.every(c => c.working != null);
  const showModels = selectors.has(NovastarSelector.Model);
  const readingVersions = diagnostics && progress?.current && progress.done === progress.total;
  const models = new Map<CabinetInfo, ReturnType<typeof describeReceivingCardModel>>();
  const counts = new Map<string, number>();
  if (showModels) {
    for (const card of cards) {
      if (card.modelId == null || card.working === false) continue;
      const model = describeReceivingCardModel(card.modelId, card.hardwareId);
      models.set(card, model);
      counts.set(model.label, (counts.get(model.label) ?? 0) + 1);
    }
  }
  return (
    <ConfigurationSection
      title="Приёмные карты"
      action={
        progress && progress.total > 0 ? (
          <Typography variant="body2" role="status" sx={{ fontVariantNumeric: 'tabular-nums' }}>
            {loading ? (readingVersions ? 'Чтение версий' : 'Опрос карт') : 'Опрос прерван'} ·{' '}
            {progress.done} из {progress.total}
          </Typography>
        ) : diagnostics ? (
          diagnostics.summary
        ) : (
          ready &&
          known &&
          !loading &&
          !failed && (
            <Typography variant="body2">
              На связи {cards.filter(c => c.working).length} из {cards.length}
            </Typography>
          )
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
          {loading && (
            <LinearProgress
              aria-label="Опрос карт"
              {...(progress &&
                progress.total > 0 &&
                progress.done < progress.total && {
                  variant: 'determinate',
                  value: (progress.done * 100) / progress.total,
                })}
            />
          )}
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
          {(counts.size > 0 || (showModels && loading && progress)) && (
            <Stack
              direction="row"
              useFlexGap
              sx={{ gap: 2, flexWrap: 'wrap', alignItems: 'baseline' }}
            >
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                Модели карт
              </Typography>
              {!counts.size && (
                <Typography variant="body2" color="text.secondary">
                  —
                </Typography>
              )}
              {Array.from(counts, ([name, count]) => (
                <Typography key={name} variant="body2">
                  <strong style={{ fontWeight: 500 }}>{name}</strong> × {count}
                </Typography>
              ))}
            </Stack>
          )}
          {screens.map(([screen, items]) => (
            <Stack key={screen} spacing={1}>
              {screens.length > 1 && (
                <Typography variant="subtitle2">Экран {Number(screen) + 1}</Typography>
              )}
              <NovastarCardGrid
                cards={items}
                current={progress?.current}
                pending={card => !!card.pending && card.working == null}
                model={card => models.get(card)}
                onSelect={diagnostics?.onSelect}
                isSelected={diagnostics?.isSelected}
                actionLabel={diagnostics?.actionLabel}
                disabled={diagnostics?.disabled}
              >
                {card => {
                  const active = progress?.current === cabinetAddress(card);
                  if (card.pending && card.working == null)
                    return (
                      <Typography
                        component="span"
                        variant="body2"
                        color={active ? 'primary' : 'text.secondary'}
                      >
                        {active ? 'Опрос…' : loading ? 'Ожидание' : 'Не опрошена'}
                      </Typography>
                    );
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
