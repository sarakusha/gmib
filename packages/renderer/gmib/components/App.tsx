import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import CloseIcon from '@mui/icons-material/Close';
import MenuIcon from '@mui/icons-material/Menu';
import SearchIcon from '@mui/icons-material/Search';
import ExtensionOutlinedIcon from '@mui/icons-material/ExtensionOutlined';
import {
  Box,
  Divider,
  IconButton,
  List,
  ListItemButton,
  ListItemSecondaryAction,
  ListItemText,
  Switch,
  Toolbar,
  Tooltip,
  Typography,
} from '@mui/material';
import { styled } from '@mui/material/styles';
import { createSelector } from '@reduxjs/toolkit';
import { useSnackbar } from 'notistack';
import React, { useCallback, useEffect, useState } from 'react';

import nata from '../../assets/nata.svg';
import novastarApi from '../api/novastar';
import ActivateDialog from '../dialogs/ActivateDialog';
import RemoteHostsDialog from '../dialogs/RemoteHostsDialog';
import SearchDialog, { nibusSearchTitle } from '../dialogs/SearchDialog';
import WindowsFirewallDialog from '../dialogs/WindowsFirewallDialog';
import WindowsTaurusRoutesDialog from '../dialogs/WindowsTaurusRoutesDialog';
import TaurusRoutesProvider from '../providers/TaurusRoutesProvider';
import { useToolbar } from '../providers/ToolbarProvider';
import { useDispatch, useSelector } from '../store';
import { setExternalMibs } from '../store/mibsSlice';
import { setAutobrightness, setProtectionProp } from '../store/configSlice';
import {
  setActivateDialogOpen,
  setBroadcastDetected,
  setCurrentTab,
  setGmibDiscoveryBlocked,
  setRemoteDialogOpen,
} from '../store/currentSlice';
import {
  selectAutobrightness,
  selectBroadcastDetected,
  selectCurrentTab,
  selectGmibDiscoveryBlocked,
  selectIsOnline,
  selectIsRemoteDialogOpen,
  selectLinks,
  selectLoading,
  selectOverheatProtection,
  selectSession,
  selectSessionVersion,
} from '../store/selectors';

import { supportsFeature } from '/@common/capabilities';
import type { LicenseRuntimeState } from '/@common/license';
import { isRemoteSession } from '/@common/remote';

import AppBar from './AppBar';
import ConnectionFeedback from '../../common/ConnectionFeedback';
import Devices from './Devices';
import Drawer from './Drawer';
import ExternalMibsDialog from './ExternalMibsDialog';
import GmibTabs from './GmibTabs';
import HttpPages from './HttpPages';

const drawerWidth = 240;

const selectTaurusConnections = createSelector(
  novastarApi.endpoints.getNovastars.select(),
  ({ data }) =>
    JSON.stringify(
      Object.values(data?.entities ?? {})
        .flatMap(device =>
          device?.taurus
            ? [
                JSON.stringify([
                  device.path,
                  device.taurus.serialNumber,
                  device.taurus.address,
                  device.taurus.authenticated,
                  device.connected,
                ]),
              ]
            : [],
        )
        .sort(),
    ),
);

const Item = styled(ListItemButton)(({ theme }) => ({
  minHeight: 56,
  borderStyle: 'solid',
  borderColor: theme.palette.divider,
  borderBottomWidth: 'thin',
}));

const Offset = styled('div')(({ theme }) => theme.mixins.toolbar);

const App: React.FC = () => {
  const [open, setOpen] = useState(true);
  const handleDrawerOpen = useCallback(() => setOpen(true), []);
  const handleDrawerClose = useCallback(() => setOpen(false), []);
  const [isSearchOpen, setSearchOpen] = useState(false);
  const [licenseState, setLicenseState] = useState<LicenseRuntimeState>();
  const searchOpen = useCallback(() => setSearchOpen(true), [setSearchOpen]);
  const searchClose = useCallback(() => setSearchOpen(false), [setSearchOpen]);
  const autobrightness = useSelector(selectAutobrightness);
  const [toolbar] = useToolbar();
  const dispatch = useDispatch();
  const tab = useSelector(selectCurrentTab);
  const online = useSelector(selectIsOnline);
  const taurusConnections = useSelector(selectTaurusConnections);
  const loading = useSelector(selectLoading);
  const { status: sessionStatus, error: sessionError } = useSelector(selectSession);
  const isRemoteDialogOpen = useSelector(selectIsRemoteDialogOpen);
  const externalMibs = useSelector(state => state.mibs.external);
  const { enabled: protectionEnabled = false } = useSelector(selectOverheatProtection) ?? {};
  const broadcastDetected = useSelector(selectBroadcastDetected);
  const gmibDiscoveryBlocked = useSelector(selectGmibDiscoveryBlocked);
  const { closeSnackbar, enqueueSnackbar } = useSnackbar();
  const links = useSelector(selectLinks);
  const hasLink = links.length > 0;
  const version = useSelector(selectSessionVersion);
  const isSchedulerSupported = supportsFeature('gmibScheduler', version, isRemoteSession);
  const remotePluginsSupported = supportsFeature('remotePlugins', version, isRemoteSession);
  const pluginsAvailable =
    licenseState?.status === 'active' &&
    ['plus', 'premium', 'enterprise'].includes(licenseState.plan ?? '') &&
    licenseState.capabilities.includes('plugins');
  useEffect(() => {
    void window.getLicenseState().then(nextState => {
      setLicenseState(nextState);
      if (!isRemoteSession && nextState && nextState.status !== 'active') {
        dispatch(setActivateDialogOpen(true));
      }
    });
  }, [dispatch]);
  useEffect(
    () =>
      window.onLicenseStateChange(nextState => {
        setLicenseState(nextState);
        if (nextState.restartRequired) {
          enqueueSnackbar(nextState.message, {
            variant: 'warning',
            persist: true,
            preventDuplicate: true,
          });
        }
      }),
    [enqueueSnackbar],
  );
  useEffect(() => {
    if (broadcastDetected) {
      enqueueSnackbar(
        `Обнаружена рассылка NovaStar с адреса ${broadcastDetected}. Возможно, запущена NovaLCT: ` +
          'она занимает порт обнаружения, поэтому GMIB не сможет найти устройства NovaStar.',
        {
          variant: 'warning',
          persist: true,
          action: key => (
            <IconButton onClick={() => closeSnackbar(key)} size="small">
              <CloseIcon fontSize="inherit" />
            </IconButton>
          ),
        },
      );
      dispatch(setBroadcastDetected());
    }
  }, [broadcastDetected, closeSnackbar, dispatch, enqueueSnackbar]);
  useEffect(() => {
    const handler = (event: Event) => {
      const [result] =
        (
          event as CustomEvent<
            Array<{ name?: string; status?: 'idle' | 'success' | 'error'; message?: string }>
          >
        ).detail ?? [];
      if (!result) return;
      enqueueSnackbar(result.message ?? `Задание "${result.name ?? ''}" выполнено`, {
        variant: result.status === 'error' ? 'error' : 'success',
        preventDuplicate: true,
        autoHideDuration: 3000,
      });
    };
    window.addEventListener('gmib-scheduler', handler);
    return () => window.removeEventListener('gmib-scheduler', handler);
  }, [enqueueSnackbar]);
  useEffect(() => {
    if (tab === 'scheduler' && !isSchedulerSupported) dispatch(setCurrentTab('help'));
  }, [dispatch, isSchedulerSupported, tab]);
  return (
    <TaurusRoutesProvider>
      <ConnectionFeedback
        online={online}
        loading={loading}
        status={sessionStatus}
        error={sessionError}
      />
      <ExternalMibsDialog
        open={externalMibs !== null}
        items={externalMibs ?? []}
        onClose={() => dispatch(setExternalMibs(null))}
        onImport={window.dialogs.openExternalMib}
        onRemove={window.dialogs.removeExternalMib}
      />
      <RemoteHostsDialog
        open={isRemoteDialogOpen}
        onClose={() => dispatch(setRemoteDialogOpen(false))}
      />
      <WindowsFirewallDialog
        warning={gmibDiscoveryBlocked}
        onClose={() => dispatch(setGmibDiscoveryBlocked())}
      />
      <ActivateDialog licenseState={licenseState} />
      <Box
        sx={{
          display: 'flex',
          width: 1,
        }}
      >
        <AppBar
          position="absolute"
          open={open}
          drawerWidth={drawerWidth}
          elevation={0}
          color="primary"
        >
          <Toolbar disableGutters={!open} sx={{ pr: open ? 0 : 3 }}>
            <IconButton
              edge="start"
              color="inherit"
              aria-label="Open drawer"
              onClick={handleDrawerOpen}
              sx={{
                flexGrow: 0,
                marginLeft: '12px',
                marginRight: '36px',
                ...(open && { display: 'none' }),
              }}
              size="large"
            >
              <MenuIcon />
            </IconButton>
            <Box
              sx={{
                flexGrow: 1,
                display: 'flex',
                alignItems: 'baseline',
                whiteSpace: 'nowrap',
              }}
            >
              <Typography
                component="h1"
                variant="h6"
                noWrap
                sx={{
                  color: 'inherit',
                  display: 'inline',
                }}
              >
                {import.meta.env.VITE_APP_NAME}
              </Typography>
              &nbsp;
              <Typography
                component="h1"
                variant="subtitle1"
                sx={{
                  color: 'inherit',
                  display: 'inline',
                }}
              >
                {version}
              </Typography>
            </Box>
            {toolbar}
            <Tooltip title={nibusSearchTitle} enterDelay={500}>
              <div>
                <IconButton
                  aria-label={nibusSearchTitle}
                  aria-haspopup="dialog"
                  color="inherit"
                  onClick={searchOpen}
                  disabled={!hasLink}
                  hidden={tab !== 'devices'}
                  sx={{ ...(tab !== 'devices' && { display: 'none' }) }}
                  size="large"
                >
                  <SearchIcon />
                </IconButton>
              </div>
            </Tooltip>
          </Toolbar>
        </AppBar>
        <Drawer
          drawerWidth={drawerWidth}
          variant="permanent"
          // classes={{
          //   paper: classNames(classes.drawerPaper, !open && classes.drawerPaperClose),
          // }}
          open={open}
        >
          <Offset
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              py: 0,
              px: 1,
              gap: 1,
            }}
          >
            <img src={nata} alt="Nata-Info" height={42} />
            <IconButton onClick={handleDrawerClose} size="large">
              <ChevronLeftIcon />
            </IconButton>
          </Offset>
          <Divider />
          <List
            sx={{
              flex: 1,
              overflow: 'auto',
              p: 0,
            }}
          >
            <Devices />
            <HttpPages />
            <Item
              onClick={() => dispatch(setCurrentTab('autobrightness'))}
              selected={tab === 'autobrightness'}
              className="YqATOnK8rERXOjt0JEXW0 rlXINR-cZo5bnISD5TaUT"
            >
              <ListItemText id="switch-autobrightness" primary="Автояркость" />
              <ListItemSecondaryAction>
                <Switch
                  edge="end"
                  onChange={() => dispatch(setAutobrightness(!autobrightness))}
                  checked={autobrightness}
                  slotProps={{
                    input: { 'aria-labelledby': 'switch-autobrightness' },
                  }}
                />
              </ListItemSecondaryAction>
            </Item>
            <Item
              selected={tab === 'overheat'}
              onClick={() => dispatch(setCurrentTab('overheat'))}
              className="kTVgvtztsObADJyScNLdK rlXINR-cZo5bnISD5TaUT"
            >
              <ListItemText id="switch-overheat-protection" primary="Защита от перегрева" />
              <ListItemSecondaryAction>
                <Switch
                  edge="end"
                  checked={protectionEnabled}
                  onClick={() => dispatch(setProtectionProp(['enabled', !protectionEnabled]))}
                  slotProps={{
                    input: { 'aria-labelledby': 'switch-overheat-protection' },
                  }}
                />
              </ListItemSecondaryAction>
            </Item>
            {isSchedulerSupported && (
              <Item
                onClick={() => dispatch(setCurrentTab('scheduler'))}
                selected={tab === 'scheduler'}
              >
                <ListItemText primary="Планировщик" />
              </Item>
            )}
            {remotePluginsSupported && (
              <Item
                disabled={!pluginsAvailable}
                onClick={() => pluginsAvailable && dispatch(setCurrentTab('plugins'))}
                selected={tab === 'plugins'}
              >
                <ExtensionOutlinedIcon sx={{ mr: 2 }} />
                <ListItemText
                  primary="Плагины"
                  secondary={pluginsAvailable ? undefined : 'Доступно с лицензией Plus'}
                />
              </Item>
            )}
            <Item onClick={() => dispatch(setCurrentTab('log'))} selected={tab === 'log'}>
              <ListItemText primary="Журнал" />
            </Item>
            <Item onClick={() => dispatch(setCurrentTab('help'))} selected={tab === 'help'}>
              <ListItemText primary="Справка" />
            </Item>
          </List>
        </Drawer>
        <Box
          component="main"
          sx={{
            flexGrow: 1,
            p: 0,
            height: '100vh',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            width: 1,
          }}
        >
          <Offset sx={{ flex: '0 0 auto' }} />
          <WindowsTaurusRoutesDialog
            connectionState={JSON.stringify([online, taurusConnections])}
          />
          <Box
            sx={{
              flex: 1,
              overflow: 'hidden',
              display: 'flex',
              position: 'relative',
            }}
          >
            <GmibTabs />
          </Box>
        </Box>
        <SearchDialog open={isSearchOpen} close={searchClose} />
      </Box>
    </TaurusRoutesProvider>
  );
};

export default App;
