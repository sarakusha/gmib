import AddIcon from '@mui/icons-material/Add';
import CloseIcon from '@mui/icons-material/Close';
import LanIcon from '@mui/icons-material/LanOutlined';
import LinkIcon from '@mui/icons-material/Link';
import ReloadIcon from '@mui/icons-material/Refresh';
import RetryIcon from '@mui/icons-material/Replay';
import UsbIcon from '@mui/icons-material/Usb';
import WarningIcon from '@mui/icons-material/WarningAmber';
import type { Interpolation } from '@mui/material';
import {
  Box,
  Button,
  CircularProgress,
  Collapse,
  IconButton,
  ListItemButton,
  ListItemIcon,
  ListItemSecondaryAction,
  ListItemText,
  Tooltip,
  Typography,
} from '@mui/material';
import type { Theme } from '@mui/material/styles';
import { css, styled } from '@mui/material/styles';
import { useSnackbar } from 'notistack';
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { TransitionGroup } from 'react-transition-group';

import charonApi, { supportsManualCharon } from '../api/charon';
import { useDiscoverMutation, useNovastars } from '../api/novastar';
import { useGetAddressesQuery } from '../api/screens';
import CharonDialog from '../dialogs/CharonDialog';
import { useTaurusRoutes } from '../providers/TaurusRoutesProvider';
import { useDispatch, useSelector } from '../store';
import { isFetchBaseQueryError } from '../store/authMiddleware';
import type { TabValues } from '../store/currentSlice';
import { setCurrentDevice, setCurrentTab } from '../store/currentSlice';
import type { DeviceStateWithParent } from '../store/devicesSlice';
import {
  filterDevicesByAddress,
  selectAllDevicesWithParent,
  selectCurrentDeviceId,
  selectCurrentTab,
  selectSessionVersion,
} from '../store/selectors';

import AccordionList from './AccordionList';
import DeviceIcon from './DeviceIcon';

import Address from '@nibus/core/Address';

import { isCharonAddress } from '/@common/charon';
import { reAddress } from '/@common/config';
import type { Novastar } from '/@common/novastar';
import { host, isRemoteSession } from '/@common/remote';

const tabName = 'devices';
const groupLabel = 'Управление через';
const masterListError = 'Не удалось обновить список устройств через GMIB';
const retryLabel = 'Повторить запрос к GMIB';
type ReloadScope = 'all' | 'master';

type DeviceItem = { name: React.ReactNode; device: DeviceStateWithParent };

function relayAddress(device: DeviceStateWithParent) {
  const path = device.parent?.path ?? device.path;
  return path && /^Charon ([\d.]+):9761 \[GMIB\]$/.exec(path)?.[1];
}

function useCharonOwners(enabled: boolean) {
  const list = charonApi.endpoints.getCharon;
  const { data, error } = list.useQueryState(undefined, {
    skip: !enabled,
    selectFromResult: ({ data, error }) => ({ data, error }),
  });
  const unsupported = error && 'status' in error && error.status === 404;
  list.useQuerySubscription(undefined, {
    skip: !enabled,
    pollingInterval: unsupported ? 0 : 3000,
    refetchOnMountOrArgChange: true,
  });
  const owners = new Map<string, string>();
  if (enabled && data && !unsupported) {
    for (const entry of [...(data.discovered ?? []), ...(data.manual ?? [])]) {
      if (entry.status === 'relay' && isCharonAddress(entry.owner))
        owners.set(entry.address, entry.owner);
    }
  }
  return owners;
}

const getItems = (addresses: string[], devices: DeviceStateWithParent[]): DeviceItem[] => {
  let rest = [...devices];
  const result: DeviceItem[] = [];
  addresses
    .filter(address => reAddress.test(address))
    .forEach(address => {
      const subs = filterDevicesByAddress(devices, new Address(address));
      if (subs.length > 0) {
        const ids = subs.map(({ id }) => id);
        rest = rest.filter(({ id }) => !ids.includes(id));
        result.push(
          ...subs.map(device => {
            const { value } = device.props.serno;
            const serno = typeof value === 'string' ? new Address(value).toString() : '';
            return {
              name: (
                <span title={serno}>
                  {address}
                  {device.connected && <small>&nbsp;{serno}</small>}
                </span>
              ),
              device,
            };
          }),
        );
      }
    });
  return [
    ...result,
    ...rest.map(device => ({
      name: device.address,
      device,
    })),
  ];
};

const noWrap = { noWrap: true };

const Wrapper = styled('div')`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
`;

const kindStyle: Interpolation<{ theme: Theme }> = ({ theme }) =>
  css({
    color: theme.palette.primary.light,
    fontSize: 14,
  });

const StyledLinkIcon = styled(LinkIcon)(kindStyle);
const StyledUsbIcon = styled(UsbIcon)(kindStyle);
const StyledLanIcon = styled(LanIcon)(kindStyle);

function ConnectionIcon({
  network,
  path,
  master,
}: {
  network: boolean;
  path: string;
  master?: string;
}) {
  const Icon = network ? StyledLanIcon : StyledUsbIcon;
  const source = master ? ` · ${groupLabel} ${displayMasterAddress(master, 'этот компьютер')}` : '';
  return (
    <Tooltip title={`${network ? 'Сеть' : 'USB'} · ${path}${source}`}>
      <Icon />
    </Tooltip>
  );
}

function isNetworkController({ taurus, isSerial, path }: Novastar): boolean {
  // Group by GMIB master independently of the physical cable shown in the icon.
  return Boolean(taurus) || (isSerial === undefined ? /^\d/.test(path) : !isSerial);
}

function displayMasterAddress(address: string, localLabel = 'Этот компьютер') {
  if (address === 'local') return isRemoteSession ? host : localLabel;
  return address.replace(/:9002$/, '');
}

function refreshError(error: unknown, fallback: string): string {
  if (
    isFetchBaseQueryError(error) &&
    (error.status === 401 || (error.status === 'PARSING_ERROR' && error.originalStatus === 401))
  ) {
    return 'Нет доступа к контроллерам';
  }
  return fallback;
}

function MasterHeader({
  id,
  address,
  divider,
  issue,
  reloading,
  onRetry,
}: {
  id: string;
  address: string;
  divider: boolean;
  issue?: 'auth' | 'unavailable';
  reloading?: ReloadScope;
  onRetry: () => void;
}) {
  const { enqueueSnackbar } = useSnackbar();
  const openMaster = async () => {
    try {
      if (!(await window.openNovastarMaster(address))) {
        enqueueSnackbar('Компьютер управления сменился. Повторите поиск', { variant: 'info' });
      }
    } catch {
      enqueueSnackbar('Не удалось открыть окно входа в GMIB', { variant: 'error' });
    }
  };
  return (
    <Box
      component="li"
      sx={{
        display: 'flex',
        alignItems: 'center',
        px: 2,
        py: 0.5,
        gap: 1,
        whiteSpace: 'normal',
        borderTop: divider ? 1 : 0,
        borderColor: 'divider',
      }}
    >
      <Box sx={{ flex: 1, overflowWrap: 'anywhere' }}>
        <Typography component="h4" variant="body2" id={id}>
          {groupLabel}{' '}
          <Typography
            component="span"
            sx={{ display: 'block' }}
            variant="body2"
            color="text.secondary"
          >
            {displayMasterAddress(address)}
          </Typography>
        </Typography>
        {issue === 'auth' && isRemoteSession && (
          <Typography variant="caption">На удалённом компьютере войдите в этот GMIB</Typography>
        )}
      </Box>
      {issue === 'unavailable' && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Tooltip title={masterListError}>
            <WarningIcon
              color="warning"
              fontSize="small"
              titleAccess={masterListError}
              tabIndex={0}
            />
          </Tooltip>
          <Tooltip title={retryLabel} describeChild>
            <span>
              <IconButton
                size="small"
                color="primary"
                aria-label={retryLabel}
                onClick={onRetry}
                disabled={!!reloading}
              >
                {reloading === 'master' ? <CircularProgress size={24} /> : <RetryIcon />}
              </IconButton>
            </span>
          </Tooltip>
        </Box>
      )}
      {issue === 'auth' && !isRemoteSession && (
        <Button size="small" sx={{ minWidth: 0 }} onClick={() => void openMaster()}>
          Войти
        </Button>
      )}
    </Box>
  );
}

const Devices: React.FC = () => {
  const dispatch = useDispatch();
  const { enqueueSnackbar } = useSnackbar();
  const devices = useSelector(selectAllDevicesWithParent);
  const current = useSelector(selectCurrentDeviceId);
  const { data: addresses = [] } = useGetAddressesQuery();
  const tab = useSelector(selectCurrentTab);
  const {
    novastars = [],
    masterAddress,
    masterIssue,
    refetch: refetchNovastars,
    isUninitialized,
  } = useNovastars();
  const master = masterAddress ?? masterIssue?.address;
  const { status } = useTaurusRoutes();
  const [discoverNovastar] = useDiscoverMutation();
  const canAddCharon = supportsManualCharon(useSelector(selectSessionVersion));
  const owners = useCharonOwners(canAddCharon && tab === tabName && devices.some(relayAddress));
  const [charonOpen, setCharonOpen] = useState(false);
  const reloadInProgress = useRef(false);
  const [reloading, setReloading] = useState<ReloadScope>();
  const reload = useCallback(
    async (scope: ReloadScope) => {
      if (reloadInProgress.current || (scope === 'master' && isUninitialized)) return;
      reloadInProgress.current = true;
      setReloading(scope);
      let message: string | undefined;
      if (scope === 'all') {
        try {
          window.nibus.reloadDevices();
        } catch {
          enqueueSnackbar('Не удалось повторить поиск устройств NiBUS', { variant: 'error' });
        }
        try {
          await discoverNovastar().unwrap();
        } catch (error) {
          message = refreshError(error, 'Не удалось повторить поиск контроллеров');
        }
      }
      try {
        const snapshot = isUninitialized ? undefined : await refetchNovastars().unwrap();
        const issue = snapshot?.masterIssue;
        if (issue?.kind === 'auth') return; // The list already offers sign-in.
        if (issue?.kind === 'unavailable') {
          message = `${masterListError} ${displayMasterAddress(issue.address)}`;
        }
      } catch (error) {
        message =
          scope === 'master'
            ? masterListError
            : refreshError(error, message ?? 'Не удалось обновить список контроллеров');
      } finally {
        reloadInProgress.current = false;
        setReloading(undefined);
      }
      if (message) enqueueSnackbar(message, { variant: 'error' });
    },
    [discoverNovastar, enqueueSnackbar, isUninitialized, refetchNovastars],
  );
  const reloadHandler = useCallback<React.EventHandler<React.BaseSyntheticEvent<Event>>>(
    e => {
      e.stopPropagation();
      void reload('all');
    },
    [reload],
  );
  const clickHandler = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const { id } = e.currentTarget.dataset; // as DeviceId;
      id && dispatch(setCurrentDevice(id));
    },
    [dispatch],
  );
  const title = useMemo(
    () => (
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: 1,
        }}
      >
        <Typography sx={{ mr: 'auto' }}>Устройства</Typography>
        {canAddCharon && (
          <IconButton
            component="span"
            nativeButton={false}
            size="small"
            color="inherit"
            title="Добавить Charon по IP"
            aria-label="Добавить Charon по IP"
            aria-haspopup="dialog"
            onClick={event => {
              event.stopPropagation();
              setCharonOpen(true);
            }}
            onKeyDown={event => event.stopPropagation()}
            onKeyUp={event => event.stopPropagation()}
          >
            <AddIcon fontSize="small" />
          </IconButton>
        )}
        <Box
          role="button"
          tabIndex={0}
          aria-disabled={!!reloading}
          title="Повторить поиск"
          onClick={reloadHandler}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              reloadHandler(e);
            }
          }}
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 32,
            height: 32,
            borderRadius: '50%',
            cursor: 'pointer',
            '&:hover': {
              bgcolor: 'action.hover',
            },
          }}
        >
          {reloading === 'all' ? <CircularProgress size={24} /> : <ReloadIcon fontSize="small" />}
        </Box>
      </Box>
    ),
    [canAddCharon, reloading, reloadHandler],
  );
  const items = getItems(addresses, devices);
  const hasItems = devices.length + novastars.length > 0 || Boolean(master);
  const localRows: React.ReactNode[] = [];
  const groups = new Map<string, { address: string; rows: React.ReactNode[] }>();
  const rowsFor = (address?: string) => {
    if (!address) return localRows;
    // NovaStar includes the HTTP port. Charon reports the same GMIB by IP only.
    const [ip] = address.split(':');
    let group = groups.get(ip);
    if (!group) {
      group = { address, rows: [] };
      groups.set(ip, group);
    }
    return group.rows;
  };
  // Keep the full master address for sign-in, even before any devices appear.
  const networkRows = master ? rowsFor(master) : [];
  for (const { name, device } of items) {
    const { id, connected, path, mib, isEmptyAddress, parent, address, category } = device;
    const removable = Boolean(parent || address.indexOf('.') !== -1);
    const gateway = relayAddress(device);
    const owner = gateway && owners.get(gateway);
    const showGateway = !parent && mib === 'charon' && owner;
    rowsFor(owner).push(
      <Collapse key={id} exit={!gateway}>
        <ListItemButton
          onClick={clickHandler}
          data-id={id}
          selected={id === current}
          disabled={!connected}
          id={`tab-${id}`}
          aria-controls={`tabpanel-${id}`}
        >
          <ListItemIcon>
            <Wrapper>
              <DeviceIcon color="inherit" device={device} />
              {parent ? (
                <Tooltip title={parent.address}>
                  <StyledLinkIcon />
                </Tooltip>
              ) : (
                path && (
                  <ConnectionIcon
                    network={mib === 'charon'}
                    path={owner ? path.replace(' [GMIB]', '') : path}
                    master={owner}
                  />
                )
              )}
            </Wrapper>
          </ListItemIcon>
          <ListItemText
            primary={
              showGateway ? <span title={address}>Charon</span> : isEmptyAddress ? category : name
            }
            secondary={showGateway ? gateway : isEmptyAddress ? path : mib}
            slotProps={{
              primary: noWrap,
              secondary: noWrap,
            }}
          />
          {removable && id && (
            <ListItemSecondaryAction>
              <IconButton
                edge="end"
                aria-label="delete"
                size="small"
                onClick={event => {
                  event.stopPropagation();
                  window.nibus.releaseDevice(id);
                }}
              >
                <CloseIcon fontSize="inherit" />
              </IconButton>
            </ListItemSecondaryAction>
          )}
        </ListItemButton>
      </Collapse>,
    );
  }
  for (const card of novastars) {
    const network = isNetworkController(card);
    const usb =
      card.taurus &&
      !isRemoteSession &&
      (!master || master === 'local') &&
      status?.usbConnections?.some(
        connection =>
          connection.serialNumber === card.taurus?.serialNumber &&
          connection.address === card.taurus.address,
      );
    const rows = network ? networkRows : localRows;
    const path = card.taurus ? `${card.taurus.address}:${card.taurus.port}` : card.path;
    rows.push(
      <Collapse key={card.path} className="yu6ODejliBoLEEgGBmOEe rlXINR-cZo5bnISD5TaUT">
        <ListItemButton
          selected={card.path === current}
          data-id={card.path}
          onClick={clickHandler}
          disabled={!card.connected && !card.taurus}
        >
          <ListItemIcon>
            <Wrapper>
              <DeviceIcon color="inherit" />
              <ConnectionIcon
                network={network && !usb}
                path={path}
                master={network ? master : undefined}
              />
            </Wrapper>
          </ListItemIcon>
          <ListItemText
            primary={card.info?.name ?? card.taurus?.aliasName ?? 'NovaStar'}
            secondary={path}
            slotProps={{
              primary: noWrap,
              secondary: noWrap,
            }}
          />
        </ListItemButton>
      </Collapse>,
    );
  }
  if (!master) localRows.push(...networkRows);
  const list = (
    <AccordionList
      name={tabName}
      title={title}
      expanded={tab === 'devices' && hasItems}
      selected={tab === 'devices' && !hasItems}
      onChange={currentTab => dispatch(setCurrentTab(currentTab as TabValues))}
    >
      <TransitionGroup>{localRows}</TransitionGroup>
      {[...groups.values()].map(({ address, rows }, index) => {
        const id = address === master ? 'novastar-master' : `charon-owner-${address}`;
        return (
          <React.Fragment key={address}>
            <MasterHeader
              id={id}
              address={address}
              divider={index > 0 || localRows.length > 0}
              issue={masterIssue?.address === address ? masterIssue.kind : undefined}
              reloading={reloading}
              onRetry={() => void reload('master')}
            />
            <TransitionGroup role="group" aria-labelledby={id}>
              {rows}
            </TransitionGroup>
          </React.Fragment>
        );
      })}
    </AccordionList>
  );
  return (
    <>
      {list}
      {canAddCharon && charonOpen && <CharonDialog onClose={() => setCharonOpen(false)} />}
    </>
  );
};

export default Devices;
