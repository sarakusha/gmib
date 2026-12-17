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
import TelemetryToolbar from './TelemetryToolbar';

import type { Novastar } from '/@common/novastar';

// const useStyles = makeStyles(theme => ({
//   grid: {
//     display: 'grid',˝˝
//     gap: 2,
//     // alignItems: 'stretch',
//   },
//   header: {
//     marginTop: theme.spacing(1),
//   },
//   item: {},
// }));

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
  const [startTelemetry] = useStartTelemetryMutation();
  const [cancelTelemetry] = useCancelTelemetryMutation();
  // const [loading, setLoading] = useState(false);
  const isBusy = !device || device.isBusy;
  const { path, screens = [], configurationId, cardProgress } = device ?? {};
  const locations = screens.map(({ info }) => info && getScreenLocation(info));
  const isTaurus = Boolean(device?.taurus);
  const version = useSelector(selectSessionVersion) ?? remoteVersion;
  const showEthernet =
    device?.connected &&
    !isTaurus &&
    screens.length > 0 &&
    supportsFeature('novastarEthernetDiagnostics', version, isRemoteSession);

  const { isLoading, telemetry: cabinets = [] } =
    useSelector(state => selectNovastarTelemetry(state, path ?? '')) ?? {};
  useEffect(() => {
    if (!active) return noop;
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
            {cabs.map(
              ({
                column,
                row,
                port,
                card,
                status,
                working,
                temperature,
                voltage,
                mcuVersion,
                fpgaVersion,
              }) => {
                const info: Record<string, unknown> = {};
                if (isTaurus) {
                  // Taurus addresses cards from zero, while NovaLCT/NCP presents them from one.
                  // Keep protocol indices in CabinetInfo and convert only the visible labels.
                  info.P = port + 1;
                  info.RC = card + 1;
                  if (selectors.has(NovastarSelector.Temperature) && temperature != null)
                    info.t = temperature;
                  if (selectors.has(NovastarSelector.Voltage) && voltage != null)
                    info.v = voltage * 1000;
                  if (selectors.has(NovastarSelector.MCU_Version) && mcuVersion)
                    info.MCU = mcuVersion;
                  if (selectors.has(NovastarSelector.FPGA_Version) && fpgaVersion)
                    info.FPGA = fpgaVersion;
                }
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
                const error = isTaurus
                  ? working
                    ? undefined
                    : 'Принимающая карта не отвечает'
                  : status || mcuVersion != null || fpgaVersion != null
                    ? undefined
                    : 'Timeout';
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
              },
            )}
          </Box>
        </React.Fragment>
      ))}
    </Box>
  );
};

export default NovastarTelemetryTab;
