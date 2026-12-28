export type FeatureName =
  | 'charonMaster'
  | 'charonManual'
  | 'charonFirmware'
  | 'novastarLocalUsb'
  | 'novastarUsbBrightness'
  | 'novastarMasterPriority'
  | 'novastarMapping'
  | 'taurusMapping'
  | 'taurusConfiguration'
  | 'novastarCardCalibration'
  | 'novastarConfiguration'
  | 'novastarNcpPreflight'
  | 'novastarTopologyRevision'
  | 'novastarCabinetLayout'
  | 'novastarRcfgxCompatibility'
  | 'novastarTopologyBackup'
  | 'novastarCardProgress'
  | 'novastarCardPortSelection'
  | 'novastarSaveAppliedCards'
  | 'novastarCardBackup'
  | 'novastarEthernetDiagnostics'
  | 'novastarTelemetryLayout'
  | 'novastarCardModels'
  | 'novastarScreenCheck'
  | 'gmibScheduler'
  | 'gmibSchedulerExpiry'
  | 'kioskMode'
  | 'playerEngine'
  | 'playerConfiguration'
  | 'playerObjectFit'
  | 'playerScheduler'
  | 'playerSchedulerExpiry'
  | 'playerPlaylistRepeat'
  | 'playerSeek'
  | 'playerShaders'
  | 'playlistTimingStatistics'
  | 'playbackStatistics'
  | 'playbackStatisticsPeriodPreset'
  | 'playbackWallClockDuration'
  | 'playbackDiagnostics'
  | 'playbackLogPath'
  | 'remotePlayerOutputState'
  | 'remotePlayerOutputVisibility'
  | 'remotePlayerOutputClose'
  | 'schedulerSecondsAndPriority'
  | 'windowZIndex'
  | 'pluginPlayerControl'
  | 'remotePlugins'
  | 'safeImageImport'
  | 'mediaFileDownload';

const minimumVersions: Record<FeatureName, string | null> = {
  charonMaster: '5.8.1',
  charonManual: '5.8.1',
  charonFirmware: '5.8.0',
  novastarLocalUsb: '5.8.2',
  novastarUsbBrightness: '5.9.0',
  novastarMasterPriority: '5.8.2',
  novastarMapping: '5.8.0',
  taurusMapping: '5.8.1',
  taurusConfiguration: '5.8.1',
  novastarCardCalibration: '5.8.1',
  novastarConfiguration: '5.8.0',
  novastarNcpPreflight: '5.8.1',
  novastarTopologyRevision: '5.8.1',
  novastarCabinetLayout: '5.8.1',
  novastarRcfgxCompatibility: '5.8.1',
  novastarTopologyBackup: '5.8.1',
  novastarCardProgress: '5.8.1',
  novastarCardPortSelection: '5.8.1',
  novastarSaveAppliedCards: '5.8.1',
  novastarCardBackup: '5.8.1',
  // Same endpoints and first release for Classic controllers and authenticated Taurus players.
  novastarEthernetDiagnostics: '5.8.1',
  novastarTelemetryLayout: '5.9.0',
  novastarCardModels: '5.9.0',
  // Cabinet tests are local until a GMIB host release supports remote commands.
  novastarScreenCheck: null,
  gmibScheduler: '5.0.1',
  gmibSchedulerExpiry: '5.7.8',
  kioskMode: '5.8.4',
  playerEngine: '4.11.0',
  playerConfiguration: '5.6.10',
  playerObjectFit: '4.11.1',
  playerScheduler: '5.0.0',
  playerSchedulerExpiry: '5.7.7',
  playerPlaylistRepeat: '5.7.4',
  playerSeek: '4.12.0',
  playerShaders: '5.0.0',
  playlistTimingStatistics: '5.7.8',
  playbackStatistics: '5.6.5',
  playbackStatisticsPeriodPreset: '5.6.6',
  playbackWallClockDuration: '5.6.6',
  playbackDiagnostics: '5.6.0',
  playbackLogPath: '5.6.1',
  remotePlayerOutputState: '5.7.6',
  remotePlayerOutputVisibility: '5.4.1',
  remotePlayerOutputClose: '5.1.1',
  schedulerSecondsAndPriority: '5.3.0',
  windowZIndex: '5.0.1',
  pluginPlayerControl: '5.7.1',
  remotePlugins: '5.7.1',
  safeImageImport: '5.7.4',
  // Existing /public media route, verified in the first extracted GMIB release.
  mediaFileDownload: '3.6.5',
};

const parseVersion = (version?: string): number[] | undefined => {
  const match = version?.match(/\d+(?:\.\d+)*/);
  return match?.[0].split('.').map(Number);
};

export const compareVersions = (left?: string, right?: string): number | undefined => {
  const leftParts = parseVersion(left);
  const rightParts = parseVersion(right);
  if (!leftParts || !rightParts) return undefined;

  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = leftParts[index] ?? 0;
    const rightPart = rightParts[index] ?? 0;
    if (leftPart !== rightPart) return leftPart > rightPart ? 1 : -1;
  }
  return 0;
};

export const supportsFeature = (
  feature: FeatureName,
  version: string | undefined,
  isRemoteSession: boolean,
): boolean => {
  if (!isRemoteSession) return true;
  const minimum = minimumVersions[feature];
  if (minimum === null) return false;
  const comparison = compareVersions(version, minimum);
  // These features require a known host version.
  if (comparison === undefined)
    return (
      feature !== 'novastarMasterPriority' &&
      feature !== 'kioskMode' &&
      feature !== 'novastarUsbBrightness' &&
      feature !== 'novastarTelemetryLayout' &&
      feature !== 'novastarCardModels'
    );
  return comparison >= 0;
};
