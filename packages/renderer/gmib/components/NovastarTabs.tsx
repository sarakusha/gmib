import { Container, Paper, Tab, Tabs } from '@mui/material';
import React, { useEffect, useState } from 'react';

import FixedHeadLayout from '../../common/FixedHeadLayout';

import { useSelector } from '../store';
import { selectCurrentTab, selectSessionVersion } from '../store/selectors';

import { supportsFeature } from '/@common/capabilities';
import { isRemoteSession, version as remoteVersion } from '/@common/remote';

import ClassicConfigurationTab from './ClassicConfigurationTab';
import NovastarDeviceTab from './NovastarDeviceTab';
import NovastarScreenCheckTab from './NovastarScreenCheckTab';
import NovastarTelemetryTab from './NovastarTelemetryTab';
import TaurusConfigurationTab from './TaurusConfigurationTab';

import type { Novastar } from '/@common/novastar';

// const useStyles = makeStyles(theme => ({
//   root: {
//     display: 'flex',
//     flexDirection: 'column',
//     width: '100%',
//   },
//   content: {
//     flexGrow: 1,
//     // display: 'flex',
//     paddingTop: theme.spacing(1),
//     // WebkitOverflowScrolling: 'touch', // Add iOS momentum scrolling.
//   },
// }));

type TabsType = 'props' | 'telemetry' | 'configuration';

const NovastarTabs: React.FC<{ device: Novastar | undefined }> = ({ device }) => {
  const [requestedTab, setValue] = useState<TabsType>('props');
  const isTaurus = Boolean(device?.taurus);
  const currentTab = useSelector(selectCurrentTab);
  const version = useSelector(selectSessionVersion) ?? remoteVersion;
  const useSharedTaurus = Boolean(
    device?.taurus?.authenticated &&
    device.taurus.ethernetConnectionId &&
    supportsFeature('taurusConfiguration', version, isRemoteSession),
  );
  const connectionId = isTaurus ? device?.taurus?.ethernetConnectionId : device?.configurationId;
  const isClassicSupported =
    Boolean(connectionId) && supportsFeature('novastarConfiguration', version, isRemoteSession);
  const hasConfiguration = isTaurus || isClassicSupported;
  const hasCheck =
    !isTaurus &&
    device?.connected &&
    device.screenCheckAvailable &&
    connectionId &&
    supportsFeature('novastarScreenCheck', version, isRemoteSession);
  const value = requestedTab === 'configuration' && !hasConfiguration ? 'props' : requestedTab;

  useEffect(() => {
    if (requestedTab !== value) setValue(value);
  }, [requestedTab, value]);
  return (
    <FixedHeadLayout className="yu6ODejliBoLEEgGBmOEe rlXINR-cZo5bnISD5TaUT">
      <Paper square>
        <Tabs
          value={value}
          indicatorColor="primary"
          textColor="primary"
          onChange={(_, newValue) => setValue(newValue ?? 'props')}
          variant="fullWidth"
        >
          <Tab label="Свойства" value="props" />
          <Tab label="Диагностика" value="telemetry" />
          {hasConfiguration && <Tab label="Конфигурация" value="configuration" />}
        </Tabs>
      </Paper>
      <Container>
        <NovastarDeviceTab device={device} selected={value === 'props'} />
        {!hasCheck && <NovastarTelemetryTab device={device} selected={value === 'telemetry'} />}
        {hasCheck && value === 'telemetry' && currentTab === 'devices' && (
          <NovastarScreenCheckTab
            key={JSON.stringify(['check', device.path, connectionId])}
            path={device.path}
            connectionId={connectionId}
            busy={device.isBusy}
          />
        )}
        {isTaurus && !useSharedTaurus && (
          <TaurusConfigurationTab
            key={device?.path}
            device={device}
            selected={value === 'configuration'}
          />
        )}
        {(isTaurus ? useSharedTaurus : isClassicSupported) && device && connectionId && (
          <ClassicConfigurationTab
            key={JSON.stringify([device.path, connectionId])}
            path={device.path}
            taurus={device.taurus}
            connectionId={connectionId}
            progress={
              supportsFeature('novastarCardProgress', version, isRemoteSession)
                ? device.cardProgress
                : undefined
            }
            deviceBusy={device.isBusy}
            selected={value === 'configuration' && currentTab === 'devices'}
          />
        )}
      </Container>
    </FixedHeadLayout>
  );
};

export default NovastarTabs;
