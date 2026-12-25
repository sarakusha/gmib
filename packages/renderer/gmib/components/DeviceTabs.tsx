import { Checkbox, Container, FormControlLabel, Paper, Tab, Tabs } from '@mui/material';
import { css } from '@mui/material/styles';
import type { DeviceId } from '@nibus/core';
import React, { useState } from 'react';

import FixedHeadLayout from '../../common/FixedHeadLayout';
import { useSelector } from '../store';
import {
  selectCurrentDeviceId,
  selectCurrentTab,
  selectDeviceById,
  selectSessionVersion,
} from '../store/selectors';

import { supportsFeature } from '/@common/capabilities';
import { supportsMinihostTelemetry } from '/@common/helpers';
import { isRemoteSession, version as remoteVersion } from '/@common/remote';

import CharonFirmwareTab from './CharonFirmwareTab';
import FirmwareTab from './FirmwareTab';
import PropertyGridTab from './PropertyGridTab';
import TelemetryTab from './TelemetryTab';

type Props = {
  id: DeviceId;
};

type TabState = 'props' | 'telemetry' | 'firmware';

const Check: React.FC<{ path: string }> = ({ path }) => {
  const [checked, setChecked] = React.useState(() => window.nibus.hasPlayerListener(path));
  const changeHandler = React.useCallback<React.ChangeEventHandler<HTMLInputElement>>(
    e => {
      if (e.target.checked) {
        window.nibus.addPlayerListener(path);
      } else {
        window.nibus.removePlayerListener(path);
      }
      setChecked(e.target.checked);
    },
    [path],
  );
  return (
    <div
      css={css`
        margin-left: auto;
        margin-right: auto;
      `}
    >
      <FormControlLabel
        control={<Checkbox checked={checked} onChange={changeHandler} />}
        label="Отправлять состояние плеера на устройство"
      />
    </div>
  );
};

const DeviceTabs: React.FC<Props> = ({ id }) => {
  const currentId = useSelector(selectCurrentDeviceId);
  const device = useSelector(state => selectDeviceById(state, id));
  const isEmpty = !device || device.isEmptyAddress;
  const [value, setValue] = useState<TabState>('props');
  const mib = device?.mib;
  const hasTelemetry = !isEmpty && supportsMinihostTelemetry(mib);
  const isMinihost3 = mib === 'minihost3';
  const version = useSelector(selectSessionVersion) ?? remoteVersion;
  const canFlashCharon =
    mib === 'charon' &&
    !isEmpty &&
    !!device.address &&
    supportsFeature('charonFirmware', version, isRemoteSession);
  const activeTab =
    (value === 'telemetry' && !hasTelemetry) ||
    (value === 'firmware' && !isMinihost3 && !canFlashCharon)
      ? 'props'
      : value;
  const tab = useSelector(selectCurrentTab);
  if (!device || !mib) return device?.path ? <Check path={device.path} /> : null;
  return (
    <FixedHeadLayout>
      <Paper square>
        <Tabs
          value={tab === 'devices' && id === currentId ? activeTab : false}
          indicatorColor="primary"
          textColor="primary"
          onChange={(_, newValue) => setValue(newValue ?? 'props')}
          variant="fullWidth"
        >
          <Tab label="Свойства" disabled={isEmpty} value="props" />
          {hasTelemetry && <Tab label="Диагностика" value="telemetry" />}
          {(isMinihost3 || canFlashCharon) && <Tab label="Прошивка" value="firmware" />}
        </Tabs>
      </Paper>
      <Container maxWidth={activeTab !== 'telemetry' ? 'sm' : undefined}>
        <PropertyGridTab id={id} selected={activeTab === 'props'} />
        {hasTelemetry && <TelemetryTab id={id} selected={activeTab === 'telemetry'} />}
        {isMinihost3 && <FirmwareTab id={id} selected={activeTab === 'firmware'} />}
        {canFlashCharon && (
          <CharonFirmwareTab device={device} selected={activeTab === 'firmware'} />
        )}
      </Container>
    </FixedHeadLayout>
  );
};

export default React.memo(DeviceTabs);
