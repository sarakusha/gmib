import { Box, Typography } from '@mui/material';
import { getScreenLocation } from '@novastar/screen/getScreenLocation';
import groupBy from 'lodash/groupBy';
import React, { useEffect, useMemo, useState } from 'react';

import { useCancelTelemetryMutation, useStartTelemetryMutation } from '../api/novastar';
import { useToolbar } from '../providers/ToolbarProvider';
import { useSelector } from '../store';
import {
  selectCurrentTab,
  selectNovastarTelemetry,
  selectSessionVersion,
} from '../store/selectors';

import { supportsFeature } from '/@common/capabilities';
import { noop, NovastarSelector } from '/@common/helpers';
import { isRemoteSession, version as remoteVersion } from '/@common/remote';

import ClassicEthernetDiagnostics from './ClassicEthernetDiagnostics';
import ModuleInfo from './ModuleInfo';
import TaurusTelemetry from './TaurusTelemetry';
import TelemetryToolbar from './TelemetryToolbar';

import type { Novastar } from '/@common/novastar';

const NovastarTelemetryTab: React.FC<{ device: Novastar | undefined; selected?: boolean }> = ({
  device,
  selected = false,
}) => {
  const [, setToolbar] = useToolbar();
  const tab = useSelector(selectCurrentTab);
  const active = selected && tab === 'devices' && device !== undefined;
  const [selectors, setSelectors] = useState(
    new Set([NovastarSelector.Temperature, NovastarSelector.Voltage]),
  );
  const [startTelemetry, request] = useStartTelemetryMutation();
  const [cancelTelemetry] = useCancelTelemetryMutation();
  const isBusy = !device || device.isBusy;
  const { path, screens = [], cardProgress, taurus } = device ?? {};
  const configurationId = taurus ? taurus.ethernetConnectionId : device?.configurationId;
  const locations = screens.map(({ info }) => info && getScreenLocation(info));
  const isTaurus = Boolean(device?.taurus);
  const ready = device?.taurus?.authenticated !== false;
  const version = useSelector(selectSessionVersion) ?? remoteVersion;
  const showEthernet =
    device?.connected &&
    (taurus ? taurus.authenticated : screens.length > 0) &&
    supportsFeature('novastarEthernetDiagnostics', version, isRemoteSession);

  const { isLoading, telemetry: cabinets = [] } =
    useSelector(state => selectNovastarTelemetry(state, path ?? '')) ?? {};
  useEffect(() => {
    if (!active || !ready) return noop;
    setToolbar(
      <>
        <TelemetryToolbar
          properties={NovastarSelector}
          selectors={selectors}
          onSelectorChanged={setSelectors}
          loading={isLoading}
          isBusy={isBusy}
          start={
            path
              ? () => {
                  void startTelemetry({ path, selectors: [...selectors] });
                }
              : undefined
          }
          cancel={
            path
              ? () => {
                  void cancelTelemetry(path);
                }
              : undefined
          }
        />
        {showEthernet && path && configurationId && (
          <ClassicEthernetDiagnostics
            key={JSON.stringify([path, configurationId])}
            path={path}
            connectionId={configurationId}
            busy={isBusy || isLoading}
            progress={cardProgress}
          />
        )}
      </>,
    );
    return () => setToolbar(null);
  }, [
    active,
    ready,
    setToolbar,
    selectors,
    isLoading,
    isBusy,
    path,
    startTelemetry,
    cancelTelemetry,
    showEthernet,
    configurationId,
    cardProgress,
  ]);

  const grouped = useMemo(
    () => Object.entries(groupBy(cabinets, cabinet => cabinet.screen)),
    [cabinets],
  );
  if (isTaurus) {
    return active ? (
      <TaurusTelemetry
        screens={grouped}
        selectors={selectors}
        loading={isLoading}
        ready={ready}
        failed={request?.isError && request.originalArgs?.path === path}
      />
    ) : null;
  }
  return (
    <Box
      sx={{
        display: active ? 'inline-block' : 'none',
      }}
    >
      {grouped.map(([screen, cabs], index) => (
        <React.Fragment key={screen}>
          <Typography
            sx={{
              color: 'inherit',
            }}
          >
            Экран #{Number(screen) + 1}
          </Typography>
          <Box
            sx={{
              display: 'grid',
              gap: '2px',
              gridTemplateColumns: `repeat(${
                locations[index]?.cols ?? Math.max(0, ...cabs.map(({ column }) => column + 1))
              }, 1fr)`,
            }}
          >
            {cabs.map(({ column, row, status, mcuVersion, fpgaVersion }) => {
              const info: Record<string, unknown> = {};
              if (status) {
                const { tempInfoInScanCard, voltageInfoInScanCard } = status;
                if (selectors.has(NovastarSelector.Temperature) && tempInfoInScanCard.IsValid)
                  info.t = tempInfoInScanCard.Value;
                if (selectors.has(NovastarSelector.Voltage) && voltageInfoInScanCard.IsValid)
                  info.v = voltageInfoInScanCard.Value * 1000;
                if (selectors.has(NovastarSelector.MCU_Version) && mcuVersion)
                  info.MCU = mcuVersion;
                if (selectors.has(NovastarSelector.FPGA_Version) && fpgaVersion)
                  info.FPGA = fpgaVersion;
              }
              const error =
                status || mcuVersion != null || fpgaVersion != null ? undefined : 'Timeout';
              return (
                <div
                  key={`${column}:${row}`}
                  style={{
                    gridColumn: column + 1,
                    gridRow: row + 1,
                  }}
                >
                  <ModuleInfo x={column} y={row} info={info} error={error} />
                </div>
              );
            })}
          </Box>
        </React.Fragment>
      ))}
    </Box>
  );
};

export default NovastarTelemetryTab;
