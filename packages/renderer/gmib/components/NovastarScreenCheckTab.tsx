import ColorLensIcon from '@mui/icons-material/ColorLens';
import HighlightIcon from '@mui/icons-material/Highlight';
import SelectAllIcon from '@mui/icons-material/SelectAll';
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
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ClassicConfigurationDevice } from '/@common/classicConfiguration';
import { canStartMeasurement } from '/@common/classicEthernet';
import { classicCardKey } from '/@common/classicReceivingCard';
import { type CabinetPreview, cabinetAddress as keyOf } from '/@common/novastarPoll';
import type { CabinetInfo } from '/@common/helpers';
import type {
  CabinetTestRequest,
  ScanUpdate,
  ScreenCheckReport,
} from '/@common/novastarScreenCheck';

import { useStartClassicEthernetMutation } from '../api/classicConfiguration';
import {
  useScanScreenMutation,
  useStopCabinetTestMutation,
  useTestCabinetMutation,
} from '../api/novastarScreenCheck';
import { useToolbar } from '../providers/ToolbarProvider';
import BusyButton from './BusyButton';
import { addressLabel, count, counterLabel, statusText } from './ethernetReadings';
import { hasGridPositions } from './NovastarCardGrid';
import NovastarCardTelemetry from './NovastarCardTelemetry';
import NovastarScreenCheckHelp from './NovastarScreenCheckHelp';
import ReceivingCardSelection, { receivingCardSelectionKey } from './ReceivingCardSelection';
import TelemetryToolbar from './TelemetryToolbar';
import { initialSelectors, telemetryProperties } from './novastarTelemetrySelectors';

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

const groupStyle = {
  ml: 1,
  '& .MuiToggleButton-root': {
    color: 'inherit',
    width: 40,
    height: 36,
    borderColor: 'rgba(255,255,255,0.38)',
    '&:hover': { bgcolor: 'rgba(255,255,255,0.12)' },
    '&.Mui-selected, &.Mui-selected:hover': { bgcolor: 'common.white', color: 'primary.dark' },
    '&.Mui-disabled': { opacity: 0.45 },
  },
};

function TestButton({
  label,
  value,
  disabled,
  onClick,
  children,
}: React.PropsWithChildren<{
  label: string;
  value: string;
  disabled?: boolean;
  onClick: () => void;
}>) {
  return (
    <Tooltip title={disabled ? '' : label} enterDelay={500}>
      <ToggleButton aria-label={label} value={value} disabled={disabled} onClick={onClick}>
        {children}
      </ToggleButton>
    </Tooltip>
  );
}

function TestIndicator({ label, compact = false }: { label: string; compact?: boolean }) {
  return (
    <Box
      component="span"
      sx={{
        position: 'relative',
        display: 'inline-flex',
        color: compact ? 'primary.main' : 'inherit',
      }}
    >
      <StopIcon sx={{ fontSize: compact ? 18 : 24 }} />
      <CircularProgress
        aria-label={label}
        color="inherit"
        size={compact ? 22 : 28}
        sx={{ position: 'absolute', top: -2, left: -2, pointerEvents: 'none' }}
      />
    </Box>
  );
}

type Preview = CabinetPreview & {
  results: Map<string, Partial<CabinetInfo>>;
  cards: Map<string, ScreenCheckReport['cards'][number]>;
};

function applyScanUpdate(prev: Preview | undefined, update: ScanUpdate): Preview | undefined {
  if ('layout' in update) return { ...update, results: new Map(), cards: new Map() };
  if (!prev) return undefined;
  if ('current' in update) return { ...prev, current: update.current };
  const { key, fields, ethernet } = update;
  const results = new Map(prev.results);
  results.set(key, { ...results.get(key), ...fields });
  const cards = ethernet ? new Map(prev.cards).set(key, ethernet) : prev.cards;
  return { ...prev, results, cards, current: undefined };
}

/** Follow the visible rows, or the grid's fallback order when positions are missing. */
function gridOrder(items: CabinetInfo[]) {
  return hasGridPositions(items)
    ? [...items].sort((a, b) => a.row - b.row || a.column - b.column)
    : items;
}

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
  const [selectors, setSelectors] = useState(initialSelectors);
  const [scan, { isLoading: scanning }] = useScanScreenMutation();
  const [test] = useTestCabinetMutation();
  const [stop] = useStopCabinetTestMutation();
  const [startMeasurement, { isLoading: resetting }] = useStartClassicEthernetMutation();
  const [preview, setPreview] = useState<Preview>();
  const [report, setReport] = useState<ScreenCheckReport>();
  const [selected, setSelected] = useState('');
  const [resetSelection, setResetSelection] = useState<Set<string>>();
  const [pinned, setPinned] = useState<Pattern>();
  const [wholeScreen, setWholeScreen] = useState(false);
  const [running, setRunning] = useState<CabinetTestRequest>();
  const [stopping, setStopping] = useState<'switch' | 'stop'>();
  const [error, setError] = useState('');
  type ActiveTest = {
    request: CabinetTestRequest;
    task: ReturnType<typeof test>;
    stopping: boolean;
    next: CabinetTestRequest[];
  };
  const active = useRef<ActiveTest | undefined>(undefined);
  const reading = useRef<ReturnType<typeof scan> | undefined>(undefined);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reading.current?.abort();
      reading.current = undefined;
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
  const routes = useMemo(
    () =>
      report?.screens.map(items => [
        ...new Set(
          gridOrder(items)
            .map(keyOf)
            .filter(key => cards.get(key)?.status === 'ok'),
        ),
      ]) ?? [],
    [report, cards],
  );
  const selectedScreen = routes.findIndex(route => route.includes(selected));
  const group = wholeScreen && report?.groupTestAvailable;
  const eligible = useMemo(
    () => (report?.revision ? report.cards.filter(canStartMeasurement).map(c => c.target) : []),
    [report],
  );
  const resetTargets = eligible.filter(t => resetSelection?.has(receivingCardSelectionKey(t)));

  const check = useCallback(async () => {
    if (reading.current || active.current) return;
    setError('');
    setReport(undefined);
    setPreview(undefined);
    const task = scan({
      path,
      connectionId,
      selectors: [...selectors],
      onProgress: update => {
        if (reading.current === task) setPreview(prev => applyScanUpdate(prev, update));
      },
    });
    reading.current = task;
    try {
      const result = await task.unwrap();
      if (reading.current !== task) return;
      setPreview(undefined);
      setReport(result);
      if (!result.groupTestAvailable) setWholeScreen(false);
      const next =
        result.cards.find(item => classicCardKey(item.target) === selected) ??
        result.cards.find(item => item.status === 'ok') ??
        result.cards[0];
      setSelected(next ? classicCardKey(next.target) : '');
    } catch (reason) {
      if (reading.current === task) {
        setReport(undefined);
        setPreview(undefined);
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
    async (next: CabinetTestRequest[] = []) => {
      const current = active.current;
      if (!current) return;
      // Repeated clicks replace the destination. An explicit Stop also clears any pending test.
      current.next = next;
      setStopping(next.length ? 'switch' : 'stop');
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
      const screen = routes.findIndex(route => route.includes(key));
      if (screen < 0) return;
      const route = routes[screen];
      const start = route.indexOf(key);
      const order = group && pinned ? [...route.slice(start), ...route.slice(0, start)] : [key];
      let queue: CabinetTestRequest[] = order.map(card => ({
        path,
        connectionId,
        pattern,
        card,
        ...(group && !pinned ? { groupScreen: screen } : {}),
        scanId: report.scanId,
        operationId: crypto.randomUUID(),
      }));
      if (active.current) {
        const current = active.current.request;
        const same = current.card === key && (pinned || current.pattern === pattern);
        await cancel(same ? [] : queue);
        return;
      }
      try {
        while (queue.length) {
          const request = queue.shift()!;
          setError('');
          setStopping(undefined);
          setSelected(request.card);
          setRunning(request);
          const current: ActiveTest = {
            request,
            task: test(request),
            stopping: false,
            next: queue,
          };
          active.current = current;
          // Stop only acknowledges cancellation. The test response confirms restoration and unlock.
          await current.task.unwrap();
          if (active.current !== current) return;
          queue = current.next;
        }
        setError('');
      } catch (reason) {
        if (!mounted.current) return;
        setError(
          errorText(reason, 'Нет ответа от GMIB. Проверьте, вернулась ли карта в исходный режим.'),
        );
        setPinned(undefined);
        setWholeScreen(false);
        setReport(undefined);
      } finally {
        active.current = undefined;
        if (mounted.current) {
          setRunning(undefined);
          setStopping(undefined);
        }
      }
    },
    [path, connectionId, report, cards, routes, group, testBlocked, pinned, cancel, test],
  );

  useEffect(() => {
    const disabled = !report || testBlocked || (!pinned && card?.status !== 'ok');
    const choose = (pattern: Pattern) => {
      if (!pinned) void run(selected, pattern);
      else if (pinned !== pattern) {
        void cancel();
        setPinned(pattern);
      }
    };
    setToolbar(
      <>
        <TelemetryToolbar
          properties={telemetryProperties}
          selectors={selectors}
          onSelectorChanged={setSelectors}
          isBusy={!running && (busy || resetting)}
          disabled={Boolean(running)}
          loading={scanning}
          start={() => void check()}
          cancel={() => {
            reading.current?.abort();
            reading.current = undefined;
            setPinned(undefined);
            setWholeScreen(false);
            setPreview(prev => prev && { ...prev, current: undefined });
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
        <ToggleButtonGroup
          aria-label="Режим проверки"
          size="small"
          sx={groupStyle}
          value={[wholeScreen && 'screen', pinned && 'click'].filter(Boolean)}
        >
          {report?.groupTestAvailable !== false && (
            <TestButton
              label="Весь экран"
              value="screen"
              disabled={
                blocked ||
                !report?.groupTestAvailable ||
                (!wholeScreen && !pinned && selectedScreen < 0)
              }
              onClick={() => setWholeScreen(value => !value)}
            >
              <SelectAllIcon />
            </TestButton>
          )}
          <TestButton
            label="Тест по клику на кабинет"
            value="click"
            disabled={!pinned && (blocked || !report?.summary.respondingCards)}
            onClick={() => {
              if (pinned) void cancel();
              setPinned(pinned ? undefined : 'identify');
            }}
          >
            {pinned ? <TouchAppIcon /> : <TouchAppOutlinedIcon />}
          </TestButton>
        </ToggleButtonGroup>
        <ToggleButtonGroup
          aria-label="Тесты кабинетов"
          size="small"
          sx={groupStyle}
          exclusive
          value={pinned ?? running?.pattern ?? null}
        >
          {testActions.map(({ pattern, label, Icon }) => {
            const activeButton = !pinned && running?.pattern === pattern;
            return (
              <TestButton
                key={pattern}
                value={pattern}
                label={activeButton ? 'Остановить' : label}
                disabled={activeButton ? stopping === 'stop' : disabled}
                onClick={() => (activeButton ? void cancel() : choose(pattern))}
              >
                {activeButton ? (
                  <TestIndicator
                    label={stopping ? 'Возвращаем исходный режим' : patterns[pattern]}
                  />
                ) : (
                  <Icon />
                )}
              </TestButton>
            );
          })}
        </ToggleButtonGroup>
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
    wholeScreen,
    selectedScreen,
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
  const screens = useMemo((): [string, CabinetInfo[]][] => {
    if (!preview) return report?.screens.map((items, index) => [String(index), items]) ?? [];
    const groups = new Map<string, CabinetInfo[]>();
    for (const cell of preview.layout) {
      const id = String(cell.screen);
      const items = groups.get(id) ?? [];
      const result = preview.results.get(keyOf(cell));
      const card = result ? { ...cell, ...result } : { ...cell, pending: true };
      items.push(card);
      groups.set(id, items);
    }
    return [...groups];
  }, [preview, report]);
  const total = useMemo(() => new Set(preview?.layout.map(keyOf)).size, [preview?.layout]);
  const testing = pinned && running;
  return (
    <>
      <NovastarCardTelemetry
        ready
        taurus={false}
        loading={scanning || resetting}
        selectors={selectors}
        screens={screens}
        progress={preview && { current: preview.current, done: preview.cards.size, total }}
        diagnostics={{
          disabled: !!preview || testBlocked || Boolean(running && !pinned),
          onSelect: c => {
            const key = keyOf(c);
            setSelected(key);
            if (pinned) void run(key, pinned);
            else setWholeScreen(false);
          },
          isSelected: c =>
            preview
              ? false
              : group && !pinned
                ? c.screen === selectedScreen && cards.get(keyOf(c))?.status === 'ok'
                : keyOf(c) === selected,
          actionLabel: c =>
            testing?.card === keyOf(c)
              ? stopping === 'stop'
                ? 'Возвращаем исходный режим…'
                : 'Остановить тест'
              : undefined,
          summary: summary && (
            <Typography variant="body2">
              На связи {summary.respondingCards} из {summary.expectedCards}
              {group &&
                (pinned
                  ? ' · Обход по клику'
                  : selectedScreen >= 0 && ' · Весь экран ' + (selectedScreen + 1))}
            </Typography>
          ),
          help: <NovastarScreenCheckHelp groupAvailable={report?.groupTestAvailable !== false} />,
          details: c => {
            const item = (preview?.cards ?? cards).get(keyOf(c));
            if (!item) return null;
            if (item.status !== 'ok') return statusText[item.status];
            if (testing?.card === keyOf(c)) {
              // Keep the indicator in the Ethernet icon's slot so the grid doesn't move on click.
              return (
                <TestIndicator
                  compact
                  label={stopping ? 'Возвращаем исходный режим' : patterns[testing.pattern]}
                />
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
