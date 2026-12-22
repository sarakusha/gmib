import ColorLensIcon from '@mui/icons-material/ColorLens';
import HighlightIcon from '@mui/icons-material/Highlight';
import SettingsEthernetIcon from '@mui/icons-material/SettingsEthernet';
import StopIcon from '@mui/icons-material/Stop';
import TouchAppIcon from '@mui/icons-material/TouchApp';
import TouchAppOutlinedIcon from '@mui/icons-material/TouchAppOutlined';
import ViewWeekIcon from '@mui/icons-material/ViewWeek';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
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
import BusyButton from './BusyButton';
import { addressLabel, count, counterLabel, statusText } from './ethernetReadings';
import NovastarCardTelemetry from './NovastarCardTelemetry';
import ReceivingCardSelection, { receivingCardSelectionKey } from './ReceivingCardSelection';
import TelemetryToolbar from './TelemetryToolbar';

type Pattern = CabinetTestRequest['pattern'];

const testActions = [
  { pattern: 'identify', label: 'Подсветить', Icon: HighlightIcon },
  { pattern: 'rgb', label: 'Тест RGB', Icon: ColorLensIcon },
  { pattern: 'lines', label: 'Линии', Icon: ViewWeekIcon },
] as const;

const patterns = {
  identify: 'Подсветка белым',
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
  const [pinned, setPinned] = useState<Pattern>();
  const [running, setRunning] = useState<CabinetTestRequest>();
  const [stopping, setStopping] = useState<'switch' | 'stop'>();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  type ActiveTest = {
    request: CabinetTestRequest;
    task: ReturnType<typeof test>;
    stopping: boolean;
    next?: CabinetTestRequest;
  };
  const active = useRef<ActiveTest | undefined>(undefined);
  const reading = useRef<ReturnType<typeof scan> | undefined>(undefined);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reading.current?.abort();
      // Closing this view aborts the HTTP request. The main process still awaits restoration.
      active.current?.task.abort();
      active.current = undefined;
    };
  }, []);

  const blocked = busy || scanning || resetting || Boolean(running);
  // Our own test holds the controller lock. A new pattern or cabinet can replace it.
  const testBlocked = scanning || resetting || (busy && !running);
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

  const cancel = useCallback(
    async (next?: CabinetTestRequest) => {
      const current = active.current;
      if (!current) return;
      // Repeated clicks replace the destination. An explicit Stop also clears any pending test.
      current.next = next;
      setStopping(next ? 'switch' : 'stop');
      if (current.stopping) return;
      current.stopping = true;
      try {
        await stop({ path, connectionId, operationId: current.request.operationId }).unwrap();
      } catch {
        if (active.current === current) {
          current.stopping = false;
          setStopping(undefined);
          setError('Не удалось отправить команду остановки. Дождитесь окончания теста.');
        }
      }
    },
    [path, connectionId, stop],
  );

  const run = useCallback(
    async (key: string, pattern: Pattern) => {
      if (!report || testBlocked || reading.current) return;
      if (cards.get(key)?.status !== 'ok') {
        if (pinned) await cancel();
        return;
      }
      let request: CabinetTestRequest | undefined = {
        path,
        connectionId,
        pattern,
        card: key,
        scanId: report.scanId,
        operationId: crypto.randomUUID(),
      };
      if (active.current) {
        const current = active.current.request;
        const same = current.card === key && (pinned || current.pattern === pattern);
        await cancel(same ? undefined : request);
        return;
      }
      try {
        do {
          setError('');
          setMessage('');
          setStopping(undefined);
          setRunning(request);
          const current: ActiveTest = { request, task: test(request), stopping: false };
          active.current = current;
          // Stop only acknowledges cancellation. The test response confirms restoration and unlock.
          const { stopped } = await current.task.unwrap();
          if (active.current !== current) return;
          request = current.next;
          if (!request)
            setMessage(
              stopped
                ? 'Тест остановлен. Исходный режим восстановлен.'
                : 'Тест завершён. Исходный режим восстановлен.',
            );
        } while (request);
        setError('');
      } catch (reason) {
        if (!mounted.current) return;
        setError(
          errorText(reason, 'Нет ответа от GMIB. Проверьте, вернулась ли карта в исходный режим.'),
        );
        setPinned(undefined);
        setReport(undefined);
      } finally {
        active.current = undefined;
        if (mounted.current) {
          setRunning(undefined);
          setStopping(undefined);
        }
      }
    },
    [path, connectionId, report, cards, testBlocked, pinned, cancel, test],
  );

  useEffect(() => {
    const disabled = testBlocked || (!pinned && card?.status !== 'ok');
    const choose = (pattern: Pattern) => {
      if (!pinned) void run(selected, pattern);
      else if (pinned !== pattern) {
        void cancel();
        setPinned(pattern);
        setMessage('');
      }
    };
    setToolbar(
      <>
        {!running && (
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
            <BusyButton
              title="Новый замер Ethernet"
              icon={<SettingsEthernetIcon />}
              disabled={blocked || !eligible.length}
              onClick={() => {
                const chosen = eligible.find(t => classicCardKey(t) === selected);
                setResetSelection(new Set(chosen ? [receivingCardSelectionKey(chosen)] : []));
              }}
            />
          </>
        )}
        <Stack
          direction="row"
          role="group"
          aria-label="Тесты кабинетов"
          sx={{ ml: 0.5, pl: 0.5, borderLeft: 1, borderColor: 'divider' }}
        >
          <BusyButton
            title="Тест по клику на кабинет"
            icon={pinned ? <TouchAppIcon /> : <TouchAppOutlinedIcon />}
            pressed={Boolean(pinned)}
            disabled={!pinned && (blocked || !report?.summary.respondingCards)}
            onClick={() => {
              if (pinned) void cancel();
              setPinned(pinned ? undefined : 'identify');
              setMessage('');
            }}
          />
          {testActions.map(({ pattern, label, Icon }) =>
            !pinned && running?.pattern === pattern ? (
              <BusyButton
                key={pattern}
                title="Остановить"
                isBusy
                disabled={stopping === 'stop'}
                icon={<StopIcon />}
                onClick={() => void cancel()}
              />
            ) : (
              <BusyButton
                key={pattern}
                title={label}
                icon={<Icon />}
                pressed={pinned && pinned === pattern}
                disabled={disabled}
                onClick={() => choose(pattern)}
              />
            ),
          )}
        </Stack>
      </>,
    );
    return () => setToolbar(null);
  }, [
    blocked,
    busy,
    resetting,
    scanning,
    card,
    testBlocked,
    pinned,
    report,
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
  const testing = pinned && running;
  return (
    <>
      <NovastarCardTelemetry
        ready
        taurus={false}
        loading={scanning || resetting}
        selectors={selectors}
        screens={report?.screens.map((items, index) => [String(index), items]) ?? []}
        diagnostics={{
          disabled: testBlocked || Boolean(running && !pinned),
          onSelect: c => {
            const key = keyOf(c);
            setSelected(key);
            setMessage('');
            if (pinned) void run(key, pinned);
          },
          isSelected: c => keyOf(c) === selected,
          actionLabel: c =>
            testing?.card === keyOf(c)
              ? stopping === 'stop'
                ? 'Возвращаем исходный режим…'
                : 'Остановить тест'
              : undefined,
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
                Выберите кабинет в сетке. Белая подсветка, RGB и линии временно меняют изображение
                на этой карте. Каждый рисунок показывается 2 секунды.
              </p>
              <p>
                Чтобы остановить тест, нажмите на квадрат в панели инструментов. В режиме «Тест по
                клику на кабинет» нажмите на карту для запуска и повторно для остановки. При
                переходе GMIB сначала вернёт предыдущую карту в исходный режим.
              </p>
            </>
          ),
          details: c => {
            const item = cards.get(keyOf(c));
            if (!item) return null;
            if (item.status !== 'ok') return statusText[item.status];
            if (testing?.card === keyOf(c)) {
              // Keep the indicator in the Ethernet icon's slot so the grid doesn't move on click.
              return (
                <Box
                  component="span"
                  sx={{ position: 'relative', display: 'inline-flex', color: 'primary.main' }}
                >
                  <StopIcon sx={{ fontSize: 18 }} />
                  <CircularProgress
                    aria-label={stopping ? 'Возвращаем исходный режим' : patterns[testing.pattern]}
                    color="inherit"
                    size={22}
                    sx={{ position: 'absolute', top: -2, left: -2, pointerEvents: 'none' }}
                  />
                </Box>
              );
            }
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
