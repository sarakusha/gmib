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
  FormControlLabel,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import { useEffect, useRef, useState } from 'react';

import { isRemoteSession } from '/@common/remote';
import type { WindowsTaurusAdapter, WindowsTaurusRouteStatus } from '/@common/windowsTaurusRoutes';

import { useTaurusRoutes } from '../providers/TaurusRoutesProvider';

const localApi = () => (isRemoteSession ? undefined : window.windowsTaurusRoutes);

const routeWarnings = (status: WindowsTaurusRouteStatus) => {
  if (!status.supported || !status.hasOtherDefaultRoute) return [];
  return status.adapters.filter(adapter =>
    status.platform === 'win32'
      ? adapter.protection === 'missing'
      : status.platform === 'linux' &&
        adapter.defaultRoutes.length > 0 &&
        adapter.selectedForInternet === true,
  );
};

const adapterInterface = (adapter: WindowsTaurusAdapter) =>
  adapter.interfaceGuid || adapter.interfaceIndex;

const signature = (
  platform: WindowsTaurusRouteStatus['platform'],
  adapter: WindowsTaurusAdapter,
): string =>
  JSON.stringify([
    adapter.deviceId,
    adapterInterface(adapter),
    adapter.protection,
    platform === 'linux' &&
      adapter.defaultRoutes
        .map(route => JSON.stringify([route.nextHop, route.metric, route.table]))
        .sort(),
  ]);

type RouteAction =
  | { kind: 'check' }
  | {
      kind: 'repair';
      adapter: WindowsTaurusAdapter;
      platform: WindowsTaurusRouteStatus['platform'];
    }
  | {
      kind: 'copy';
      adapter: WindowsTaurusAdapter;
      showCommands: (commands: string) => void;
      automatic?: boolean;
    }
  | {
      kind: 'automatic';
      adapter: WindowsTaurusAdapter;
      enabled: boolean;
      platform: WindowsTaurusRouteStatus['platform'];
    };

type AdapterProps = {
  adapter: WindowsTaurusAdapter;
  platform: WindowsTaurusRouteStatus['platform'];
  routeInspectionComplete: boolean;
  elevated: boolean;
  disabled: boolean;
  run: (action: RouteAction) => void;
};

function AdapterActions({
  adapter,
  platform,
  routeInspectionComplete,
  elevated,
  disabled,
  run,
}: AdapterProps) {
  const [confirmed, setConfirmed] = useState(false);
  const [confirmedRndisScope, setConfirmedRndisScope] = useState(false);
  const [commands, setCommands] = useState('');
  const showCommands = (text: string) => setCommands(text);
  const isLinux = platform === 'linux';
  const canChange =
    Boolean(adapter.deviceId) &&
    (isLinux
      ? routeInspectionComplete && adapter.defaultRoutes.length > 0
      : platform === 'win32' && adapter.protection === 'missing');
  const isTaurus = adapter.confirmedTaurus || confirmed;
  const alreadyProtected = isLinux && adapter.protection === 'enabled' && !adapter.autoEnabled;
  const canSetAutomatic =
    platform !== 'unsupported' && Boolean(adapter.deviceId) && adapter.automaticSupported !== false;
  const canToggleAutomatic =
    canSetAutomatic && !alreadyProtected && adapter.autoEnabled !== undefined;
  const nextAutomatic = !adapter.autoEnabled;
  const needsConfirmation =
    (canChange || (canToggleAutomatic && nextAutomatic)) && !adapter.confirmedTaurus;
  const automaticDisabled =
    disabled || (nextAutomatic && (!isTaurus || (isLinux && !confirmedRndisScope)));
  const automaticLabel = nextAutomatic
    ? isLinux
      ? 'Настроить защиту как в gmib-kiosk'
      : 'Включить автоисправление'
    : isLinux
      ? 'Удалить правило GMIB'
      : 'Выключить автоисправление';
  const automaticCopyLabel = nextAutomatic
    ? isLinux
      ? 'Копировать команду настройки'
      : 'Копировать команду включения'
    : isLinux
      ? 'Копировать команду удаления правила GMIB'
      : 'Копировать команду выключения';

  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Typography sx={{ fontWeight: 'bold' }}>{adapter.interfaceAlias}</Typography>
      <Typography>
        {adapter.confirmedTaurus ? 'Taurus' : 'USB-серийный номер'} —{' '}
        {adapter.serialNumber || 'недоступен'}
      </Typography>
      {platform === 'linux' ? (
        <Typography>
          Настройка gmib-kiosk (маршруты и DNS) —{' '}
          {adapter.protection === 'enabled'
            ? 'задана в Netplan'
            : adapter.protection === 'missing'
              ? 'не задана полностью'
              : 'не удалось проверить'}
          .
        </Typography>
      ) : (
        <Typography>
          {adapter.protection === 'enabled' &&
            'Защита включена. Windows игнорирует маршрут по умолчанию через этот адаптер.'}
          {adapter.protection === 'missing' &&
            'Защита выключена. Исправление включит IgnoreDefaultRoutes для этого адаптера.'}
          {adapter.protection === 'unknown' &&
            'Не удалось определить настройку защиты от маршрута по умолчанию.'}
        </Typography>
      )}
      {routeInspectionComplete && !adapter.defaultRoutes.length && (
        <Typography>Активного маршрута 0.0.0.0/0 через этот адаптер нет.</Typography>
      )}
      {adapter.defaultRoutes.map(({ nextHop, metric, table }) => (
        <Typography key={JSON.stringify([nextHop, metric, table])}>
          Маршрут 0.0.0.0/0 через {nextHop}, метрика {metric}
          {table && `, таблица ${table}`}
        </Typography>
      ))}
      {adapter.dnsServers.length > 0 && (
        <Typography>DNS на адаптере — {adapter.dnsServers.join(', ')}</Typography>
      )}
      {isLinux && adapter.defaultRoutes.length > 0 && adapter.selectedForInternet === false && (
        <Typography color="text.secondary">Сейчас система выбирает другой маршрут.</Typography>
      )}
      {!elevated && (canChange || canToggleAutomatic) && !commands && (
        <Typography variant="body2" sx={{ mt: 1 }}>
          {isLinux
            ? 'Выполните скопированные команды в терминале с правами root.'
            : 'Выполните скопированные команды в PowerShell от имени администратора.'}
        </Typography>
      )}
      {needsConfirmation && !confirmed && (
        <Alert severity="info" sx={{ mt: 1 }}>
          Сверьте серийный номер и подтвердите устройство, чтобы разблокировать кнопки.
        </Alert>
      )}
      {needsConfirmation && (
        <FormControlLabel
          control={
            <Checkbox
              checked={confirmed}
              disabled={disabled}
              onChange={(_, checked) => {
                setConfirmed(checked);
                setConfirmedRndisScope(false);
                setCommands('');
              }}
            />
          }
          label="Подтверждаю, что это подключённый Taurus"
        />
      )}
      {canChange && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
          {elevated && (
            <Button
              variant="contained"
              disabled={disabled || !isTaurus}
              onClick={() => run({ kind: 'repair', adapter, platform })}
            >
              Исправить
            </Button>
          )}
          <Button
            variant={elevated ? 'text' : 'contained'}
            disabled={disabled || !isTaurus}
            onClick={() => {
              setCommands('');
              run({ kind: 'copy', adapter, showCommands });
            }}
          >
            Копировать команды
          </Button>
        </Box>
      )}
      {canSetAutomatic && (
        <Stack spacing={1} sx={{ mt: 2 }}>
          {isLinux ? (
            <>
              <Typography sx={{ fontWeight: 'bold' }}>Постоянная защита USB RNDIS</Typography>
              <Typography>
                {alreadyProtected
                  ? 'Защита уже настроена.'
                  : adapter.autoEnabled === true
                    ? 'Правило Netplan от GMIB сохранено. Оно вступает в силу после перезагрузки.'
                    : adapter.autoEnabled === false
                      ? 'Правило Netplan от GMIB не установлено.'
                      : 'Не удалось проверить наличие правила Netplan от GMIB.'}
              </Typography>
              {!alreadyProtected && (
                <Typography variant="body2">
                  {adapter.autoEnabled
                    ? 'При удалении правила GMIB остальные файлы Netplan сохранятся. Изменение вступит в силу после перезагрузки.'
                    : 'После перезагрузки Netplan будет игнорировать маршруты и DNS, полученные по DHCP через rndis_host.'}
                </Typography>
              )}
              {canToggleAutomatic && nextAutomatic && (
                <FormControlLabel
                  control={
                    <Checkbox
                      checked={confirmedRndisScope}
                      disabled={disabled || !isTaurus}
                      onChange={(_, checked) => {
                        setConfirmedRndisScope(checked);
                        setCommands('');
                      }}
                    />
                  }
                  label="Подтверждаю отключение выхода в интернет через все USB RNDIS-адаптеры, включая модемы"
                />
              )}
            </>
          ) : (
            <>
              <Typography sx={{ fontWeight: 'bold' }}>
                Автоисправление для этого Taurus —{' '}
                {adapter.autoEnabled === true
                  ? 'включено'
                  : adapter.autoEnabled === false
                    ? 'выключено'
                    : 'статус неизвестен'}
              </Typography>
              <Typography variant="body2">
                Задача планировщика нужна, только если Windows создаёт новый адаптер при
                переподключении.
              </Typography>
            </>
          )}
          {isLinux && canToggleAutomatic && nextAutomatic && !confirmedRndisScope && isTaurus && (
            <Typography variant="body2">
              Для копирования и применения правила поставьте галочку выше.
            </Typography>
          )}
          {canToggleAutomatic && (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              {elevated && (
                <Button
                  disabled={automaticDisabled}
                  onClick={() => {
                    setCommands('');
                    run({ kind: 'automatic', adapter, enabled: nextAutomatic, platform });
                  }}
                >
                  {automaticLabel}
                </Button>
              )}
              <Button
                disabled={automaticDisabled}
                onClick={() => {
                  setCommands('');
                  run({ kind: 'copy', adapter, showCommands, automatic: nextAutomatic });
                }}
              >
                {automaticCopyLabel}
              </Button>
            </Box>
          )}
        </Stack>
      )}
      {commands && (
        <>
          <Typography sx={{ mt: 1 }}>
            {platform === 'win32'
              ? 'Выполните команды в PowerShell от имени администратора.'
              : 'Выполните команды в терминале с правами администратора.'}{' '}
            Затем нажмите «Проверить снова».
          </Typography>
          <Paper
            component="pre"
            variant="outlined"
            sx={{
              m: 0,
              mt: 1,
              p: 1,
              maxHeight: '25vh',
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              userSelect: 'text',
            }}
          >
            {commands}
          </Paper>
        </>
      )}
    </Paper>
  );
}

export default function WindowsTaurusRoutesDialog({
  connectionState,
}: {
  connectionState: string;
}) {
  const { status, setStatus, requestedDeviceId, requestDevice } = useTaurusRoutes();
  const api = localApi();
  const runAction = useRef<(action: RouteAction) => void>(() => undefined);
  const requestInspection = useRef<() => void>(() => undefined);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [actionDeviceId, setActionDeviceId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [inspectionFailed, setInspectionFailed] = useState(false);
  const [feedback, setFeedback] = useState<{ severity: 'error' | 'success'; message: string }>();

  useEffect(() => {
    if (!api?.isSupportedPlatform && !api?.inspectUsbOnly) return;
    let stopped = false;
    let running = false;
    let queued = false;
    let scheduled = false;

    const check = async (): Promise<WindowsTaurusRouteStatus> => {
      try {
        const next = await api.inspect();
        if (!stopped) {
          setStatus(next);
          setInspectionFailed(false);
          if (!next.hasOtherDefaultRoute) {
            requestDevice(undefined);
            setActionDeviceId(undefined);
          }
          const current = new Set(
            routeWarnings(next).map(adapter => signature(next.platform, adapter)),
          );
          setDismissed(previous => previous.filter(entry => current.has(entry)));
        }
        return next;
      } catch (error) {
        if (!stopped) setInspectionFailed(true);
        throw error;
      }
    };

    const run = async (action?: RouteAction) => {
      if (stopped || running) return;
      running = true;
      setBusy(true);
      if (action && action.kind !== 'check') setActionDeviceId(action.adapter.deviceId);
      if (action) setFeedback(undefined);
      try {
        if (action?.kind === 'copy') {
          const commands =
            action.automatic === undefined
              ? await api.commands(action.adapter.deviceId)
              : await api.automaticCommands(action.adapter.deviceId, action.automatic);
          if (stopped) return;
          action.showCommands(commands);
          await navigator.clipboard.writeText(commands);
          if (!stopped) setFeedback({ severity: 'success', message: 'Команды скопированы.' });
        } else if (action?.kind === 'automatic') {
          await api.setAutomatic(action.adapter.deviceId, action.enabled);
          if (stopped) return;
          const next = await check();
          if (
            !next.adapters.some(
              adapter =>
                adapter.deviceId === action.adapter.deviceId &&
                adapter.autoEnabled === action.enabled,
            )
          ) {
            throw new Error(
              action.platform === 'linux'
                ? 'Повторная проверка не подтвердила изменение правила Netplan.'
                : 'Повторная проверка не подтвердила состояние автоисправления.',
            );
          }
          if (!stopped)
            setFeedback({
              severity: 'success',
              message:
                action.platform === 'linux'
                  ? action.enabled
                    ? 'Правило Netplan от GMIB сохранено. Для применения нужна перезагрузка.'
                    : 'Правило Netplan от GMIB удалено. Для применения нужна перезагрузка.'
                  : action.enabled
                    ? 'Автоисправление включено.'
                    : 'Автоисправление выключено.',
            });
        } else if (action?.kind === 'repair') {
          await api.repair(action.adapter.deviceId);
          if (stopped) return;
          const next = await check();
          const repaired = next.adapters.find(
            adapter =>
              adapter.deviceId === action.adapter.deviceId &&
              adapterInterface(adapter) === adapterInterface(action.adapter),
          );
          if (
            !repaired ||
            (action.platform === 'win32'
              ? repaired.protection !== 'enabled'
              : next.routeInspectionComplete === false || repaired.defaultRoutes.length > 0)
          ) {
            throw new Error('Повторная проверка не подтвердила исправление.');
          }
          if (!stopped) {
            setFeedback({
              severity: 'success',
              message:
                action.platform === 'win32'
                  ? 'Проверка подтвердила, что IgnoreDefaultRoutes включён.'
                  : 'Активный маршрут по умолчанию удалён. DHCP может добавить его снова.',
            });
          }
        } else {
          await check();
        }
      } catch (error) {
        if (!stopped) {
          setFeedback({
            severity: 'error',
            message: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        running = false;
        if (!stopped) {
          if (queued) {
            queued = false;
            scheduleInspection();
          } else {
            setBusy(false);
          }
        }
      }
    };

    const scheduleInspection = () => {
      if (stopped || scheduled) return;
      if (running) {
        queued = true;
        return;
      }
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        if (running) queued = true;
        else void run();
      });
    };

    runAction.current = action => void run(action);
    requestInspection.current = scheduleInspection;
    const events = ['online', 'offline', 'focus'] as const;
    for (const event of events) window.addEventListener(event, scheduleInspection);
    scheduleInspection();
    return () => {
      stopped = true;
      for (const event of events) window.removeEventListener(event, scheduleInspection);
    };
  }, [api, setStatus, requestDevice]);

  useEffect(() => requestInspection.current(), [connectionState]);
  useEffect(() => {
    if (requestedDeviceId) requestInspection.current();
  }, [requestedDeviceId]);

  if (!api?.isSupportedPlatform) return null;
  if (!status?.hasOtherDefaultRoute) return null;
  const adapters = status.adapters;
  const warnings = routeWarnings(status);
  const warningKey = (adapter: WindowsTaurusAdapter) => signature(status.platform, adapter);
  const deviceId = requestedDeviceId ?? actionDeviceId;
  const visible = deviceId ? adapters.filter(adapter => adapter.deviceId === deviceId) : warnings;
  const relevantWarnings = warnings.filter(adapter => visible.includes(adapter));
  const open =
    Boolean(deviceId) || warnings.some(adapter => !dismissed.includes(warningKey(adapter)));
  const close = () => {
    if (busy) return;
    setDismissed(previous => [...new Set([...previous, ...relevantWarnings.map(warningKey)])]);
    setActionDeviceId(undefined);
    setFeedback(undefined);
    requestDevice(undefined);
  };
  const run = (action: RouteAction) => runAction.current(action);

  return (
    <>
      {!open && warnings.some(adapter => !adapter.confirmedTaurus) && (
        <Alert
          severity="warning"
          action={
            <Button
              color="inherit"
              onClick={() => {
                setDismissed([]);
                requestInspection.current();
              }}
            >
              Подробнее
            </Button>
          }
        >
          {status.platform === 'win32'
            ? 'Защита USB-сети выключена. Сверьте серийный номер Taurus.'
            : 'Система выбирает USB-адаптер для выхода в интернет. Сверьте серийный номер Taurus.'}
        </Alert>
      )}
      <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
        <DialogTitle>USB-сеть Taurus</DialogTitle>
        <DialogContent>
          <Stack spacing={2}>
            {status?.diagnostic && <Alert severity="info">{status.diagnostic}</Alert>}
            {busy && <DialogContentText>Проверяем USB-сеть…</DialogContentText>}
            {relevantWarnings.length > 0 && (
              <Alert severity="warning">
                {status.platform === 'win32'
                  ? 'Windows может выбрать USB-адаптер вместо основной сети. Включите защиту, чтобы сохранить доступ в интернет и VPN.'
                  : 'Система направляет трафик через USB-адаптер. Интернет или VPN могут перестать работать.'}
              </Alert>
            )}
            {visible.map(adapter => (
              <AdapterActions
                key={warningKey(adapter)}
                adapter={adapter}
                platform={status.platform}
                routeInspectionComplete={status.routeInspectionComplete !== false}
                elevated={status.elevated}
                disabled={busy || inspectionFailed || !status.supported}
                run={run}
              />
            ))}
            {!visible.length &&
              status?.supported &&
              !status.diagnostic &&
              !inspectionFailed &&
              !feedback && (
                <DialogContentText>USB-сетевые адаптеры Taurus не найдены.</DialogContentText>
              )}
            {feedback && <Alert severity={feedback.severity}>{feedback.message}</Alert>}
            {inspectionFailed && !busy && (
              <DialogContentText>
                Данные об адаптере устарели. Нажмите «Проверить снова», чтобы обновить их и
                разблокировать действия.
              </DialogContentText>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button disabled={busy} onClick={() => run({ kind: 'check' })}>
            Проверить снова
          </Button>
          <Button disabled={busy} onClick={close}>
            {relevantWarnings.length ? 'Позже' : 'Закрыть'}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
