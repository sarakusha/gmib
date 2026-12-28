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

import { cabinetAddress } from '/@common/novastarPoll';
import { supportsFeature } from '/@common/capabilities';
import { noop, NovastarSelector } from '/@common/helpers';
import { isRemoteSession, version as remoteVersion } from '/@common/remote';

import ClassicEthernetDiagnostics from './ClassicEthernetDiagnostics';
import NovastarCardTelemetry from './NovastarCardTelemetry';
import TelemetryToolbar from './TelemetryToolbar';
import {
  initialSelectors,
  legacyTelemetryProperties,
  telemetryProperties,
} from './novastarTelemetrySelectors';

import type { Novastar } from '/@common/novastar';

const NovastarTelemetryTab: React.FC<{ device: Novastar | undefined; selected?: boolean }> = ({
  device,
  selected = false,
}) => {
  const [, setToolbar] = useToolbar();
  const tab = useSelector(selectCurrentTab);
  const active = selected && tab === 'devices' && device !== undefined;
  const [selectedProperties, setSelectors] = useState(initialSelectors);
  const [startTelemetry, request] = useStartTelemetryMutation();
  const [cancelTelemetry] = useCancelTelemetryMutation();
  const isBusy = !device || device.isBusy;
  const { path, screens = [], cardProgress, taurus } = device ?? {};
  const configurationId = taurus ? taurus.ethernetConnectionId : device?.configurationId;
  const isTaurus = Boolean(device?.taurus);
  const ready = device?.taurus?.authenticated !== false;
  const version = useSelector(selectSessionVersion) ?? remoteVersion;
  const supportsModels = supportsFeature('novastarCardModels', version, isRemoteSession);
  const selectors = useMemo(
    () =>
      supportsModels
        ? selectedProperties
        : new Set([...selectedProperties].filter(item => item !== NovastarSelector.Model)),
    [selectedProperties, supportsModels],
  );
  const showEthernet =
    device?.connected &&
    (taurus ? taurus.authenticated : screens.length > 0) &&
    supportsFeature('novastarEthernetDiagnostics', version, isRemoteSession);

  const {
    isLoading,
    preview: layout,
    telemetry: cabinets = [],
  } = useSelector(state => selectNovastarTelemetry(state, path ?? '')) ?? {};
  const preview = supportsFeature('novastarTelemetryLayout', version, isRemoteSession)
    ? layout
    : undefined;
  useEffect(() => {
    if (!active || !ready) return noop;
    setToolbar(
      <>
        <TelemetryToolbar
          properties={supportsModels ? telemetryProperties : legacyTelemetryProperties}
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
    supportsModels,
    isLoading,
    isBusy,
    path,
    startTelemetry,
    cancelTelemetry,
    showEthernet,
    configurationId,
    cardProgress,
  ]);

  const grouped = useMemo(() => {
    if (!preview) return Object.entries(groupBy(cabinets, cabinet => cabinet.screen));
    const key = (card: (typeof cabinets)[number]) => card.screen + '/' + cabinetAddress(card);
    const results = new Map(cabinets.map(card => [key(card), card]));
    const cells = preview.layout.map(card => results.get(key(card)) ?? { ...card, pending: true });
    return Object.entries(groupBy(cells, card => card.screen));
  }, [cabinets, preview]);
  return active ? (
    <NovastarCardTelemetry
      screens={grouped}
      progress={
        preview && { current: preview.current, done: cabinets.length, total: preview.layout.length }
      }
      selectors={selectors}
      loading={isLoading}
      taurus={isTaurus}
      ready={ready}
      failed={request?.isError && request.originalArgs?.path === path}
    />
  ) : null;
};

export default NovastarTelemetryTab;
