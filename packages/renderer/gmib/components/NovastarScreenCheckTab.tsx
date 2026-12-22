import ColorLensIcon from '@mui/icons-material/ColorLens';
import HighlightIcon from '@mui/icons-material/Highlight';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import SettingsEthernetIcon from '@mui/icons-material/SettingsEthernet';
import StopIcon from '@mui/icons-material/Stop';
import ViewWeekIcon from '@mui/icons-material/ViewWeek';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  LinearProgress,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ClassicConfigurationDevice } from '/@common/classicConfiguration';
import { canStartMeasurement } from '/@common/classicEthernet';
import { classicCardKey } from '/@common/classicReceivingCard';
import { type CabinetInfo, NovastarSelector } from '/@common/helpers';
import type { CabinetTestRequest, ScreenCheckReport } from '/@common/novastarScreenCheck';

import { useStartClassicEthernetMutation } from '../api/classicConfiguration';
import {
  useScanScreenMutation,
  useStopCabinetTestMutation,
  useTestCabinetMutation,
} from '../api/novastarScreenCheck';
import { useToolbar } from '../providers/ToolbarProvider';
import { addressLabel, count, counterLabel, statusText } from './ethernetReadings';
import NovastarCardTelemetry from './NovastarCardTelemetry';
import ReceivingCardSelection, { receivingCardSelectionKey } from './ReceivingCardSelection';
import TelemetryToolbar from './TelemetryToolbar';

const patterns = {
  identify: 'Подсветка красным',
  rgb: 'Красный → зелёный → синий',
  lines: 'Горизонтали → вертикали → диагонали',
};

const keyOf = ({ sender, port, card }: CabinetInfo) =>
  classicCardKey({ sender, port, receivingCard: card });

function errorText(error: unknown, fallback: string) {
  if (error && typeof error === 'object') {
    if (
      ('status' in error && error.status === 404) ||
      ('originalStatus' in error && error.originalStatus === 404)
    )
      return 'Диагностика недоступна на этом подключении.';
    if ('data' in error && error.data && typeof error.data === 'object' && 'message' in error.data)
      return String(error.data.message);
  }
  return fallback;
}

function Action({
  label,
  onClick,
  disabled,
  children,
}: React.PropsWithChildren<{
  label: string;
  onClick: () => void;
  disabled?: boolean;
}>) {
  return (
    <Tooltip title={label} enterDelay={500}>
      <span>
        <IconButton
          size="large"
          color="inherit"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </IconButton>
      </span>
    </Tooltip>
  );
}

export default function NovastarScreenCheckTab({
  path,
  connectionId,
  busy,
}: ClassicConfigurationDevice & { busy: boolean }) {
  const [, setToolbar] = useToolbar();
  const [selectors, setSelectors] = useState(
    new Set([NovastarSelector.Temperature, NovastarSelector.Voltage]),
  );
  const [scan, { isLoading: scanning }] = useScanScreenMutation();
  const [test] = useTestCabinetMutation();
  const [stop] = useStopCabinetTestMutation();
  const [startMeasurement, { isLoading: resetting }] = useStartClassicEthernetMutation();
  const [report, setReport] = useState<ScreenCheckReport>();
  const [selected, setSelected] = useState('');
  const [resetSelection, setResetSelection] = useState<Set<string>>();
  const [running, setRunning] = useState<CabinetTestRequest>();
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const active = useRef<ReturnType<typeof test> | undefined>(undefined);
  const reading = useRef<ReturnType<typeof scan> | undefined>(undefined);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reading.current?.abort();
      // Closing this view aborts the HTTP request. The main process still awaits restoration.
      active.current?.abort();
    };
  }, []);

  const blocked = busy || scanning || resetting || Boolean(running);
  const cards = useMemo(
    () => new Map(report?.cards.map(c => [classicCardKey(c.target), c])),
    [report],
  );
  const card = cards.get(selected);
  const eligible = useMemo(
    () => (report?.revision ? report.cards.filter(canStartMeasurement).map(c => c.target) : []),
    [report],
  );
  const resetTargets = eligible.filter(t => resetSelection?.has(receivingCardSelectionKey(t)));

  const check = useCallback(async () => {
    if (reading.current || active.current) return;
    setError('');
    setMessage('');
    const task = scan({ path, connectionId, selectors: [...selectors] });
    reading.current = task;
    try {
      const result = await task.unwrap();
      if (reading.current !== task) return;
      setReport(result);
      const next =
        result.cards.find(item => classicCardKey(item.target) === selected) ??
        result.cards.find(item => item.status === 'ok') ??
        result.cards[0];
      setSelected(next ? classicCardKey(next.target) : '');
    } catch (reason) {
      if (reading.current === task) {
        setReport(undefined);
        setError(errorText(reason, 'Не удалось проверить связь с картами.'));
      }
    } finally {
      if (reading.current === task) reading.current = undefined;
    }
  }, [path, connectionId, scan, selectors, selected]);

  const measure = async () => {
    if (blocked || !report?.revision || !resetTargets.length) return;
    setResetSelection(undefined);
    setError('');
    setMessage('');
    try {
      await startMeasurement({
        path,
        connectionId,
        expectedRevision: report.revision,
        targets: resetTargets,
        confirmReset: true,
      }).unwrap();
      if (mounted.current) await check();
    } catch (reason) {
      setReport(undefined);
      setError(errorText(reason, 'Запуск замера не подтверждён. Проверьте показания повторно.'));
    }
  };

  const run = useCallback(
    async (pattern: CabinetTestRequest['pattern']) => {
      if (!report || card?.status !== 'ok' || blocked || active.current || reading.current) return;
      const request = {
        path,
        connectionId,
        pattern,
        card: selected,
        scanId: report.scanId,
        operationId: crypto.randomUUID(),
      };
      setError('');
      setMessage('');
      setRunning(request);
      const task = test(request);
      active.current = task;
      try {
        const { stopped } = await task.unwrap();
        setError('');
        setMessage(
          stopped
            ? 'Тест остановлен. Исходный режим восстановлен.'
            : 'Тест завершён. Исходный режим восстановлен.',
        );
      } catch (reason) {
        setError(
          errorText(reason, 'Нет ответа от GMIB. Проверьте, вернулась ли карта в исходный режим.'),
        );
        setReport(undefined);
      } finally {
        active.current = undefined;
        setRunning(undefined);
        setStopping(false);
      }
    },
    [path, connectionId, report, card, blocked, selected, test],
  );

  const cancel = useCallback(async () => {
    if (!running || stopping) return;
    setStopping(true);
    const task = active.current;
    try {
      await stop({ path, connectionId, operationId: running.operationId }).unwrap();
    } catch {
      if (active.current === task) {
        setStopping(false);
        setError('Не удалось отправить команду остановки. Дождитесь окончания теста.');
      }
    }
  }, [path, connectionId, running, stopping, stop]);

  useEffect(() => {
    const disabled = blocked || card?.status !== 'ok';
    setToolbar(
      running ? (
        <Action label="Остановить" disabled={stopping} onClick={() => void cancel()}>
          <StopIcon />
        </Action>
      ) : (
        <>
          <TelemetryToolbar
            properties={NovastarSelector}
            selectors={selectors}
            onSelectorChanged={setSelectors}
            isBusy={busy || resetting}
            loading={scanning}
            start={() => void check()}
            cancel={() => {
              reading.current?.abort();
              reading.current = undefined;
              setReport(undefined);
            }}
          />
          <Action
            label="Новый замер Ethernet"
            disabled={blocked || !eligible.length}
            onClick={() => {
              const chosen = eligible.find(t => classicCardKey(t) === selected);
              setResetSelection(new Set(chosen ? [receivingCardSelectionKey(chosen)] : []));
            }}
          >
            <RestartAltIcon />
          </Action>
          <Action label="Подсветить" disabled={disabled} onClick={() => void run('identify')}>
            <HighlightIcon />
          </Action>
          <Action label="Тест RGB" disabled={disabled} onClick={() => void run('rgb')}>
            <ColorLensIcon />
          </Action>
          <Action label="Линии" disabled={disabled} onClick={() => void run('lines')}>
            <ViewWeekIcon />
          </Action>
        </>
      ),
    );
    return () => setToolbar(null);
  }, [
    blocked,
    busy,
    resetting,
    scanning,
    card,
    check,
    selectors,
    eligible,
    selected,
    run,
    running,
    stopping,
    cancel,
    setToolbar,
  ]);

  const summary = report?.summary;
  return (
    <>
      <NovastarCardTelemetry
        ready
        taurus={false}
        loading={scanning || resetting}
        selectors={selectors}
        screens={report?.screens.map((items, index) => [String(index), items]) ?? []}
        diagnostics={{
          disabled: blocked,
          onSelect: c => {
            setSelected(keyOf(c));
            setMessage('');
          },
          isSelected: c => keyOf(c) === selected,
          summary: summary && (
            <Typography variant="body2">
              На связи {summary.respondingCards} из {summary.expectedCards}
            </Typography>
          ),
          help: (
            <>
              <p>
                Наведите на значок Ethernet рядом с показаниями. В скобках — прирост ошибок с
                предыдущего опроса. «Нет данных» может означать, что замер не запущен.
              </p>
              <p>
                Для нового замера нажмите «Новый замер Ethernet» и подтвердите сброс счётчиков
                выбранных карт.
              </p>
              <p>
                Выберите кабинет в сетке. Подсветка, RGB и линии временно меняют изображение на этой
                карте. Каждый рисунок показывается 2 секунды.
              </p>
            </>
          ),
          details: c => {
            const item = cards.get(keyOf(c));
            if (!item) return null;
            if (item.status !== 'ok') return statusText[item.status];
            const delta = summary?.ports
              .find(p => p.port === c.port && p.sender === c.sender)
              ?.bitErrors.find(b => b.receivingCard === c.card)?.delta;
            const errors = count(item);
            const title =
              'Ошибки Ethernet — ' + counterLabel(item) + (delta ? ' (+' + delta + ')' : '');
            return (
              <Tooltip title={title} placement="top" arrow>
                <span
                  role="img"
                  aria-label={title}
                  style={{ display: 'inline-flex', alignItems: 'center' }}
                >
                  <SettingsEthernetIcon
                    color={errors === undefined ? 'action' : errors ? 'warning' : 'success'}
                    sx={{ fontSize: 18 }}
                  />
                </span>
              </Tooltip>
            );
          },
        }}
      />
      <Stack spacing={1} sx={{ px: 2, py: 1.5 }}>
        {running && (
          <>
            <LinearProgress />
            <Typography role="status" variant="body2">
              {stopping ? 'Возвращаем исходный режим…' : patterns[running.pattern]}
            </Typography>
          </>
        )}
        {error && <Alert severity="error">{error}</Alert>}
        {message && <Alert severity="success">{message}</Alert>}
        {summary && !scanning && (
          <>
            {summary.respondingSenders < summary.senders && (
              <Alert severity="warning">Ответили не все контроллеры.</Alert>
            )}
            {summary.ports.map(
              ({ sender, port, respondingCards, expectedCards, suspectedBreak }) => (
                <Typography key={sender + '/' + port} variant="body2" color="text.secondary">
                  {summary.senders > 1 && 'К' + (sender + 1) + ' · '}Порт {port + 1} —{' '}
                  {respondingCards} из {expectedCards}
                  {suspectedBreak &&
                    '. Проверьте соединение между картами ' +
                      (suspectedBreak.after + 1) +
                      ' и ' +
                      (suspectedBreak.firstMissing + 1) +
                      '.'}
                </Typography>
              ),
            )}
          </>
        )}
      </Stack>
      <Dialog
        open={Boolean(resetSelection)}
        onClose={() => setResetSelection(undefined)}
        aria-labelledby="counter-title"
      >
        <DialogTitle id="counter-title">Начать новый замер Ethernet?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            Счётчики ошибок Ethernet выбранных карт будут обнулены.
          </DialogContentText>
          {resetSelection &&
            (eligible.length === 1 && resetTargets.length ? (
              addressLabel(eligible[0])
            ) : (
              <ReceivingCardSelection
                targets={eligible}
                selected={resetSelection}
                onChange={setResetSelection}
                disabled={blocked}
                selectByPort
              />
            ))}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setResetSelection(undefined)}>Отмена</Button>
          <Button
            variant="contained"
            color="warning"
            disabled={blocked || !resetTargets.length}
            onClick={() => void measure()}
          >
            Обнулить и начать
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
