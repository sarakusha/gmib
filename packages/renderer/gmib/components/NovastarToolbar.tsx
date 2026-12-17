import PinIcon from '@mui/icons-material/Pin';
import PinOutlinedIcon from '@mui/icons-material/PinOutlined';
import UsbIcon from '@mui/icons-material/Usb';
import ReloadIcon from '@mui/icons-material/Refresh';
import { IconButton, Tooltip } from '@mui/material';
import { useSnackbar } from 'notistack';
import React from 'react';

import { supportsFeature } from '/@common/capabilities';
import { isTaurusPath } from '/@common/novastar';
import { isRemoteSession, version as remoteVersion } from '/@common/remote';

import { useNovastar, useReloadMutation, useSetMappingMutation } from '../api/novastar';
import { useTaurusUsb } from '../providers/TaurusRoutesProvider';
import { useSelector } from '../store';
import { selectCurrentDeviceId, selectSessionVersion } from '../store/selectors';

import BusyButton from './BusyButton';

const NovastarToolbar: React.FC = () => {
  const path = useSelector(selectCurrentDeviceId);
  const version = useSelector(selectSessionVersion) ?? remoteVersion;
  const { novastar, isFetching } = useNovastar(path);
  const usb = useTaurusUsb(novastar?.taurus?.serialNumber);
  const [reload] = useReloadMutation();
  const [setMapping, { isLoading: isMappingPending }] = useSetMappingMutation({
    fixedCacheKey: path,
  });
  const { enqueueSnackbar } = useSnackbar();
  const unavailable = !novastar?.connected || novastar.isBusy;
  const taurus = path && isTaurusPath(path);
  const connectionId =
    taurus && novastar?.taurus?.authenticated ? novastar.taurus.ethernetConnectionId : undefined;
  const mappingSupported =
    novastar?.mappingEnabled !== undefined &&
    (!taurus || Boolean(connectionId)) &&
    supportsFeature(taurus ? 'taurusMapping' : 'novastarMapping', version, isRemoteSession);
  const mappingEnabled = novastar?.mappingEnabled === true;
  const mappingDisabled = unavailable || isMappingPending || isFetching;

  const toggleMapping = async () => {
    if (!path || !mappingSupported || mappingDisabled) return;
    try {
      await setMapping({
        path,
        enabled: !mappingEnabled,
        ...(connectionId ? { connectionId } : {}),
      }).unwrap();
    } catch (error) {
      const missingEndpoint =
        typeof error === 'object' && error !== null && 'status' in error && error.status === 404;
      enqueueSnackbar(
        missingEndpoint
          ? 'Управление номерами кабинетов недоступно на этом хосте'
          : 'Не удалось переключить номера кабинетов',
        { variant: 'error' },
      );
    }
  };

  return (
    <>
      <BusyButton
        className="yu6ODejliBoLEEgGBmOEe rlXINR-cZo5bnISD5TaUT"
        icon={<ReloadIcon />}
        title="Обновить"
        onClick={() => {
          if (path) void reload(path);
        }}
        isBusy={novastar?.isBusy}
        disabled={unavailable}
      />
      {usb?.needsProtection && (
        <Tooltip title="USB-сеть Taurus" enterDelay={500} describeChild>
          <IconButton color="inherit" size="large" aria-label="USB-сеть Taurus" onClick={usb.open}>
            <UsbIcon />
          </IconButton>
        </Tooltip>
      )}
      {mappingSupported && (
        <Tooltip title="Номера кабинетов" enterDelay={1000} describeChild>
          <span>
            <IconButton
              color="inherit"
              size="large"
              aria-label="Номера кабинетов"
              aria-pressed={mappingEnabled}
              disabled={mappingDisabled}
              onClick={() => void toggleMapping()}
            >
              {mappingEnabled ? <PinIcon /> : <PinOutlinedIcon />}
            </IconButton>
          </span>
        </Tooltip>
      )}
    </>
  );
};

export default NovastarToolbar;
