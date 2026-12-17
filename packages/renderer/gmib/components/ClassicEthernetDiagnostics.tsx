import GridViewIcon from '@mui/icons-material/GridView';
import HelpOutlinedIcon from '@mui/icons-material/HelpOutlined';
import RefreshIcon from '@mui/icons-material/Refresh';
import SettingsEthernetIcon from '@mui/icons-material/SettingsEthernet';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  LinearProgress,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import React, { useEffect, useRef, useState } from 'react';

import {
  useDiagnoseClassicEthernetMutation,
  useStartClassicEthernetMutation,
} from '../api/classicConfiguration';

import {
  canStartMeasurement,
  type ClassicEthernetCard,
  type ClassicEthernetReport,
} from '/@common/classicEthernet';
import {
  classicCardKey,
  type ClassicCardProgress,
  type ClassicCardTarget,
} from '/@common/classicReceivingCard';
import type { ClassicConfigurationDevice } from '/@common/classicConfiguration';

const addressLabel = (t: ClassicCardTarget) =>
  `Контроллер ${t.sender + 1}, порт ${t.port + 1}, карта ${t.receivingCard + 1}`;

const statusText = {
  ok: 'На связи',
  timeout: 'Нет ответа',
  'negative-ack': 'Ошибка карты',
  'invalid-response': 'Неверный ответ',
};

const count = ({ bitErrors }: ClassicEthernetCard) =>
  bitErrors?.outcome === 'ok' ? bitErrors.value : undefined;

function counterLabel(card: ClassicEthernetCard, previous?: number) {
  const value = count(card);
  if (value === undefined) {
    if (card.status !== 'ok') return '—';
    if (card.bitErrors?.outcome === 'timeout') return 'Нет ответа';
    return 'Нет данных';
  }
  if (value === 65535) return '65 535 (предел)';
  return previous !== undefined && value > previous
    ? `${value} (+${value - previous})`
    : String(value);
}

function errorMessage(error: unknown, resetting: boolean) {
  if (error && typeof error === 'object') {
    if (
      ('status' in error && error.status === 404) ||
      ('originalStatus' in error && error.originalStatus === 404)
    )
      return 'Диагностика недоступна на этом узле GMIB.';
    if ('data' in error && error.data && typeof error.data === 'object' && 'message' in error.data)
      return String(error.data.message);
  }
  if (resetting) return 'Нет ответа от GMIB. Счётчики могли сброситься. Проверьте показания.';
  return 'Не удалось получить ответ от GMIB. Повторите проверку.';
}

function CabinetMap({ report }: { report: ClassicEthernetReport }) {
  const cards = new Map(report.cards.map(card => [classicCardKey(card.target), card]));
  return report.screens?.map(({ cabinets = [], width, height }, index) => {
    if (cabinets.length < 2 || width <= 0 || height <= 0) return null;
    const x = Math.min(...cabinets.map(c => c.x));
    const y = Math.min(...cabinets.map(c => c.y));
    return (
      <Box key={index} sx={{ mt: 1.5, mb: 1 }}>
        {report.screens && report.screens.length > 1 && (
          <Typography variant="caption">Экран {index + 1}</Typography>
        )}
        <svg
          role="img"
          aria-label={`Связь с картами экрана ${index + 1}`}
          viewBox={`${x} ${y} ${width} ${height}`}
          width="100%"
          style={{ display: 'block', maxHeight: 150 }}
        >
          {cabinets.map((c, i) => {
            const key = classicCardKey(c);
            const card = cards.get(key);
            if (!card) return null;
            const errors = count(card);
            const color =
              card.status !== 'ok'
                ? 'error.main'
                : errors
                  ? 'warning.dark'
                  : errors === undefined
                    ? 'text.secondary'
                    : 'success.main';
            const label = `${c.sender ? `К${c.sender + 1} · ` : ''}П${c.port + 1} · ${c.receivingCard + 1}`;
            return (
              <Box component="g" key={`${key}:${i}`} sx={{ color }}>
                <title>
                  {addressLabel(c)} — {statusText[card.status]}, ошибки Ethernet —{' '}
                  {counterLabel(card)}
                </title>
                <rect
                  x={c.x}
                  y={c.y}
                  width={c.width}
                  height={c.height}
                  fill="currentColor"
                  fillOpacity={0.14}
                  stroke="currentColor"
                  vectorEffect="non-scaling-stroke"
                />
                <text
                  x={c.x + c.width / 2}
                  y={c.y + c.height / 2}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="currentColor"
                  fontWeight={600}
                  fontSize={Math.min(c.height * 0.36, c.width / (label.length * 0.75), width / 27)}
                >
                  {label}
                </text>
              </Box>
            );
          })}
        </svg>
      </Box>
    );
  });
}

function EthernetResults({
  report,
  showMap,
  toggleMap,
  eligible,
  blocked,
  previous,
  selection,
  setSelection,
}: {
  report: ClassicEthernetReport;
  showMap: boolean;
  toggleMap: () => void;
  eligible: ClassicEthernetCard[];
  blocked: boolean;
  previous: Map<string, number | undefined>;
  selection: Set<string>;
  setSelection: React.Dispatch<React.SetStateAction<Set<string>>>;
}) {
  const cards = [...report.cards].sort(
    ({ target: a }, { target: b }) =>
      a.sender - b.sender || a.port - b.port || a.receivingCard - b.receivingCard,
  );
  const online = cards.filter(c => c.status === 'ok').length;
  const withErrors = cards.filter(c => count(c)).length;
  const hasMap = report.screens?.some(
    s => (s.cabinets?.length ?? 0) > 1 && s.width > 0 && s.height > 0,
  );
  const selectable = cards.length > 1 && eligible.length > 0;
  return (
    <>
      <Stack direction="row" sx={{ flexWrap: 'wrap', alignItems: 'center', columnGap: 2, mb: 1 }}>
        <Typography variant="subtitle2">
          На связи {online} из {cards.length}
        </Typography>
        {withErrors > 0 && (
          <Typography variant="body2" color="warning.dark">
            С ошибками — {withErrors}
          </Typography>
        )}
        {hasMap && (
          <Button
            size="small"
            sx={{ ml: 'auto' }}
            startIcon={<GridViewIcon />}
            aria-expanded={showMap}
            onClick={toggleMap}
          >
            {showMap ? 'Скрыть схему' : 'Схема'}
          </Button>
        )}
      </Stack>
      {hasMap && showMap && <CabinetMap report={report} />}
      <Table
        size="small"
        stickyHeader
        aria-label="Диагностика приёмных карт"
        sx={{
          '& .MuiTableCell-root': { px: 0.75 },
          '& tbody tr:last-child td': { borderBottom: 0 },
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        <TableHead>
          <TableRow>
            {selectable && (
              <TableCell padding="checkbox">
                <Checkbox
                  size="small"
                  disabled={blocked}
                  checked={selection.size === eligible.length}
                  indeterminate={selection.size > 0 && selection.size < eligible.length}
                  slotProps={{
                    input: { 'aria-label': 'Выбрать все доступные карты' },
                  }}
                  onChange={(_, checked) =>
                    setSelection(
                      new Set(checked ? eligible.map(c => classicCardKey(c.target)) : []),
                    )
                  }
                />
              </TableCell>
            )}
            <TableCell>Адрес</TableCell>
            <TableCell>Связь</TableCell>
            <TableCell align="right">Ошибки</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {cards.map(card => {
            const { target, status } = card;
            const key = classicCardKey(target);
            return (
              <TableRow key={key} selected={selection.has(key)}>
                {selectable && (
                  <TableCell padding="checkbox">
                    {canStartMeasurement(card) && (
                      <Checkbox
                        size="small"
                        disabled={blocked}
                        checked={selection.has(key)}
                        slotProps={{ input: { 'aria-label': addressLabel(target) } }}
                        onChange={(_, checked) =>
                          setSelection(prev => {
                            const next = new Set(prev);
                            if (checked) next.add(key);
                            else next.delete(key);
                            return next;
                          })
                        }
                      />
                    )}
                  </TableCell>
                )}
                <TableCell>{`К${target.sender + 1} · П${target.port + 1} · ${target.receivingCard + 1}`}</TableCell>
                <TableCell sx={{ color: status === 'ok' ? 'success.main' : 'error.main' }}>
                  {statusText[status]}
                </TableCell>
                <TableCell
                  align="right"
                  sx={{
                    color: count(card) ? 'warning.dark' : undefined,
                    fontWeight: count(card) ? 600 : undefined,
                  }}
                >
                  {counterLabel(card, previous.get(key))}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </>
  );
}

type Props = ClassicConfigurationDevice & { busy: boolean; progress?: ClassicCardProgress | null };

export default function ClassicEthernetDiagnostics({ path, connectionId, busy, progress }: Props) {
  const [diagnose] = useDiagnoseClassicEthernetMutation();
  const [start] = useStartClassicEthernetMutation();
  const [open, setOpen] = useState(false);
  const [help, setHelp] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [selection, setSelection] = useState(new Set<string>());
  const [operation, setOperation] = useState<'read' | 'start'>();
  const [message, setMessage] = useState<string>();
  const [report, setReport] = useState<ClassicEthernetReport>();
  const [previous, setPrevious] = useState(new Map<string, number | undefined>());
  const request = useRef<ReturnType<typeof diagnose> | undefined>(undefined);
  const generation = useRef(0);
  const lock = useRef(false);
  useEffect(
    () => () => {
      generation.current++;
      request.current?.abort();
    },
    [],
  );
  const cards = report?.cards ?? [];
  const eligible = report?.revision ? cards.filter(canStartMeasurement) : [];
  const selected =
    cards.length === 1 ? eligible : eligible.filter(c => selection.has(classicCardKey(c.target)));
  const blocked = busy || Boolean(operation);

  const close = () => {
    if (operation === 'start') return;
    generation.current++;
    request.current?.abort();
    request.current = undefined;
    lock.current = false;
    setOperation(undefined);
    setOpen(false);
    setShowMap(false);
    setConfirm(false);
    setHelp(false);
  };
  const check = async (reset = false) => {
    if (lock.current || busy || (reset && (!report?.revision || !selected.length))) return;
    lock.current = true;
    const id = ++generation.current;
    const restarting = new Set(reset ? selected.map(c => classicCardKey(c.target)) : []);
    let started = false;
    setOpen(true);
    setConfirm(false);
    setMessage(undefined);
    setSelection(new Set());
    setOperation(reset ? 'start' : 'read');
    try {
      const address = { path, connectionId };
      if (reset && report?.revision) {
        await start({
          ...address,
          expectedRevision: report.revision,
          targets: selected.map(c => c.target),
          confirmReset: true,
        }).unwrap();
        if (id !== generation.current) return;
        started = true;
        setOperation('read');
        setReport(undefined);
      }
      request.current = diagnose(address);
      const next = await request.current.unwrap();
      if (id !== generation.current) return;
      const sameLayout = next.revision && next.revision === report?.revision;
      setPrevious(
        new Map(
          (sameLayout ? cards : [])
            .filter(c => !restarting.has(classicCardKey(c.target)))
            .map(c => [classicCardKey(c.target), count(c)]),
        ),
      );
      setReport(next);
      for (const card of next.cards) {
        if (count(card) !== undefined) restarting.delete(classicCardKey(card.target));
      }
      if (restarting.size) setMessage('Команда принята, но часть счётчиков не вернула показания.');
    } catch (error) {
      if (id !== generation.current) return;
      setReport(undefined);
      setMessage(
        started
          ? 'Замер запущен. Не удалось прочитать показания. Нажмите «Проверить».'
          : errorMessage(error, reset),
      );
    } finally {
      if (id === generation.current) {
        request.current = undefined;
        lock.current = false;
        setOperation(undefined);
      }
    }
  };

  return (
    <>
      <Tooltip title="Связь Ethernet" enterDelay={500}>
        <span>
          <IconButton
            aria-label="Связь Ethernet"
            aria-haspopup="dialog"
            color="inherit"
            size="large"
            onClick={() => void check()}
            disabled={blocked}
          >
            <SettingsEthernetIcon />
          </IconButton>
        </span>
      </Tooltip>
      <Dialog
        open={open}
        onClose={close}
        fullWidth
        maxWidth="sm"
        aria-labelledby="ethernet-title"
        slotProps={{
          paper: { sx: { m: { xs: 1, sm: 4 }, width: { xs: 'calc(100% - 16px)', sm: '100%' } } },
        }}
      >
        <DialogTitle id="ethernet-heading" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <span id="ethernet-title">Связь Ethernet</span>
          <IconButton
            size="small"
            aria-label="О диагностике Ethernet"
            aria-expanded={help}
            onClick={() => setHelp(!help)}
          >
            <HelpOutlinedIcon fontSize="small" />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers sx={{ px: { xs: 1.5, sm: 3 } }}>
          {help && (
            <Stack spacing={0.5} sx={{ mb: 2, typography: 'body2', color: 'text.secondary' }}>
              <p>
                <strong>Проверить</strong> — обновить показания без сброса.
              </p>
              <p>
                <strong>Новый замер</strong> — обнулить счётчики выбранных карт и начать отсчёт.
              </p>
              <p>К — контроллер, П — порт, последнее число — номер карты в цепочке.</p>
              <p>В скобках — прирост ошибок с прошлой проверки.</p>
              <p>Если карта на связи, но показаний нет, счётчик может быть выключен.</p>
            </Stack>
          )}
          {operation ? (
            <Stack spacing={1}>
              <Typography>
                {operation === 'start' ? 'Запуск замера' : 'Проверка связи'}
                {progress && ` · карта ${progress.card} из ${progress.total}`}
              </Typography>
              <LinearProgress
                variant={progress ? 'determinate' : 'indeterminate'}
                value={progress?.percent}
              />
            </Stack>
          ) : (
            <>
              {message && <Alert severity={report ? 'warning' : 'error'}>{message}</Alert>}
              {report &&
                (!cards.length ? (
                  <Typography>В схеме нет приёмных карт.</Typography>
                ) : (
                  <EthernetResults
                    report={report}
                    showMap={showMap}
                    toggleMap={() => setShowMap(!showMap)}
                    eligible={eligible}
                    blocked={blocked}
                    previous={previous}
                    selection={selection}
                    setSelection={setSelection}
                  />
                ))}
            </>
          )}
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap' }}>
          {!operation && eligible.length > 0 && (
            <Button
              color="warning"
              disabled={blocked || !selected.length}
              onClick={() => setConfirm(true)}
            >
              Новый замер{cards.length > 1 && selected.length ? ` (${selected.length})` : ''}
            </Button>
          )}
          {!operation && (
            <Button startIcon={<RefreshIcon />} disabled={blocked} onClick={() => void check()}>
              Проверить
            </Button>
          )}
          <Button onClick={close} disabled={operation === 'start'}>
            {operation === 'read' ? 'Отменить' : 'Закрыть'}
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog open={confirm} onClose={() => setConfirm(false)} aria-labelledby="ethernet-reset">
        <DialogTitle id="ethernet-reset">Начать новый замер?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {selected.length === 1
              ? addressLabel(selected[0].target)
              : 'Выбрано карт — ' + selected.length}
            . Показания счётчиков ошибок Ethernet будут сброшены.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirm(false)}>Отмена</Button>
          <Button
            variant="contained"
            color="warning"
            disabled={blocked}
            onClick={() => void check(true)}
          >
            Обнулить и начать
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
