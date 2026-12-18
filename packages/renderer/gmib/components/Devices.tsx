import AddIcon from '@mui/icons-material/Add';
import CloseIcon from '@mui/icons-material/Close';
import LanIcon from '@mui/icons-material/LanOutlined';
import LinkIcon from '@mui/icons-material/Link';
import ReloadIcon from '@mui/icons-material/Refresh';
import UsbIcon from '@mui/icons-material/Usb';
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

import { supportsManualCharon } from '../api/charon';
import { useDiscoverMutation, useNovastars } from '../api/novastar';
import { useGetAddressesQuery } from '../api/screens';
import CharonDialog from '../dialogs/CharonDialog';
import { useDispatch, useSelector } from '../store';
import { isFetchBaseQueryError } from '../store/authMiddleware';
import type { TabValues } from '../store/currentSlice';
import { setCurrentDevice, setCurrentTab } from '../store/currentSlice';
import type { DeviceStateWithParent } from '../store/devicesSlice';
// import { updateNovastarDevices } from '../store/novastarThunks';
import {
  filterDevicesByAddress,
  selectAllDevicesWithParent,
  selectCurrentDeviceId,
  selectCurrentTab,
  selectSessionVersion,
} from '../store/selectors';
// import { reloadSession } from '../store/sessionSlice';

import AccordionList from './AccordionList';
import DeviceIcon from './DeviceIcon';

import Address from '@nibus/core/Address';

import { reAddress } from '/@common/config';
import type { Novastar } from '/@common/novastar';
import { isRemoteSession } from '/@common/remote';

const tabName = 'devices';

type DeviceItem = { name: React.ReactNode; device: DeviceStateWithParent };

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

function ConnectionIcon({ network, path }: { network: boolean; path: string }) {
  const Icon = network ? StyledLanIcon : StyledUsbIcon;
  return (
    <Tooltip title={`${network ? 'Сеть' : 'USB'} · ${path}`}>
      <Icon />
    </Tooltip>
  );
}

function isNetworkController({ taurus, isSerial, path }: Novastar): boolean {
  // Taurus uses TCP even over RNDIS. Older hosts may omit isSerial for classic controllers.
  return Boolean(taurus) || (isSerial === undefined ? /^\d/.test(path) : !isSerial);
}

const displayMasterAddress = (address: string) => address.replace(/:9002$/, '');

function refreshError(error: unknown, fallback: string): string {
  if (
    isFetchBaseQueryError(error) &&
    (error.status === 401 || (error.status === 'PARSING_ERROR' && error.originalStatus === 401))
  ) {
    return 'Нет доступа к устройствам NovaStar/Taurus';
  }
  return fallback;
}

function MasterLogin({ address }: { address: string }) {
  const { enqueueSnackbar } = useSnackbar();
  const openMaster = async () => {
    try {
      if (!(await window.openNovastarMaster(address))) {
        enqueueSnackbar('Мастер NovaStar сменился. Повторите поиск', { variant: 'info' });
      }
    } catch {
      enqueueSnackbar('Не удалось открыть окно входа на мастер NovaStar', { variant: 'error' });
    }
  };
  return (
    <Box component="li" sx={{ display: 'flex', alignItems: 'center', px: 2, py: 0.5, gap: 1 }}>
      <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
        {isRemoteSession ? 'На удалённом компьютере войдите на мастер NovaStar' : 'Мастер NovaStar'}{' '}
        {displayMasterAddress(address)}
      </Typography>
      {!isRemoteSession && (
        <Button size="small" onClick={() => void openMaster()}>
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
    masterIssue,
    refetch: refetchNovastars,
    isUninitialized,
  } = useNovastars();
  const loginAddress = masterIssue?.kind === 'auth' ? masterIssue.address : undefined;
  const [discoverNovastar] = useDiscoverMutation();
  const canAddCharon = supportsManualCharon(useSelector(selectSessionVersion));
  const [charonOpen, setCharonOpen] = useState(false);
  const reloadInProgress = useRef(false);
  const [reloading, setReloading] = useState(false);
  // const [, setAccordion] = useAccordion();
  const reloadHandler = useCallback<React.EventHandler<React.BaseSyntheticEvent<Event>>>(
    e => {
      e.stopPropagation();
      if (reloadInProgress.current) return;
      reloadInProgress.current = true;
      setReloading(true);
      void (async () => {
        try {
          window.nibus.reloadDevices();
        } catch {
          enqueueSnackbar('Не удалось повторить поиск устройств NiBUS', { variant: 'error' });
        }
        let message: string | undefined;
        try {
          await discoverNovastar().unwrap();
        } catch (error) {
          message = refreshError(error, 'Не удалось повторить поиск NovaStar/Taurus');
        }
        try {
          const snapshot = isUninitialized ? undefined : await refetchNovastars().unwrap();
          const issue = snapshot?.masterIssue;
          if (issue?.kind === 'auth') return; // The list already offers sign-in.
          if (issue?.kind === 'unavailable') {
            message = `Мастер NovaStar ${displayMasterAddress(issue.address)} недоступен`;
          }
        } catch (error) {
          message = refreshError(error, message ?? 'Не удалось обновить список NovaStar/Taurus');
        } finally {
          reloadInProgress.current = false;
          setReloading(false);
        }
        if (message) enqueueSnackbar(message, { variant: 'error' });
      })();
    },
    [discoverNovastar, enqueueSnackbar, isUninitialized, refetchNovastars],
  );
  // if (!current && (devices.length > 0 || novastars.length > 0)) {
  //   dispatch(setCurrentDevice(devices[0]?.id ?? novastars[0]?.path));
  // }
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
          aria-disabled={reloading}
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
          {reloading ? <CircularProgress size={24} /> : <ReloadIcon fontSize="small" />}
        </Box>
      </Box>
    ),
    [canAddCharon, reloading, reloadHandler],
  );
  const items = getItems(addresses, devices);
  const hasItems = devices.length + novastars.length > 0 || Boolean(loginAddress);
  const list = (
    <AccordionList
      name={tabName}
      title={title}
      expanded={tab === 'devices' && hasItems}
      selected={tab === 'devices' && !hasItems}
      onChange={currentTab => dispatch(setCurrentTab(currentTab as TabValues))}
    >
      {loginAddress && <MasterLogin address={loginAddress} />}
      <TransitionGroup>
        {items.map(({ name, device }) => {
          const { id, connected, path, mib, isEmptyAddress, parent, address, category } = device;
          const removable = Boolean(parent || address.indexOf('.') !== -1);
          // Reflect.getMetadata('parent', device);
          // const mib = Reflect.getMetadata('mib', device);
          // const desc = device.connection?.description ?? {};
          // let Icon = DeviceIcon;
          // if (!parent && desc.link) {
          //   Icon = DeviceHubIcon;
          // } else if (mib && mib.startsWith('minihost')) {
          //   Icon = TvIcon;
          // }
          return (
            <Collapse key={id}>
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
                      path && <ConnectionIcon network={mib === 'charon'} path={path} />
                    )}
                  </Wrapper>
                </ListItemIcon>
                <ListItemText
                  primary={isEmptyAddress ? category : name}
                  secondary={isEmptyAddress ? path : mib}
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
            </Collapse>
          );
        })}
        {novastars.map(card => (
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
                    network={isNetworkController(card)}
                    path={card.taurus ? `${card.taurus.address}:${card.taurus.port}` : card.path}
                  />
                </Wrapper>
              </ListItemIcon>
              <ListItemText
                primary={card.info?.name ?? card.taurus?.aliasName ?? 'NovaStar'}
                secondary={card.taurus ? `${card.taurus.address}:${card.taurus.port}` : card.path}
                slotProps={{
                  primary: noWrap,
                  secondary: noWrap,
                }}
              />
            </ListItemButton>
          </Collapse>
        ))}
      </TransitionGroup>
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
