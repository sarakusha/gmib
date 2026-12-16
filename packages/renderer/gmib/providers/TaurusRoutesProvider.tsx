import { createContext, type PropsWithChildren, useContext, useMemo, useState } from 'react';

import { isRemoteSession } from '/@common/remote';
import type { WindowsTaurusRouteStatus } from '/@common/windowsTaurusRoutes';

type RoutesContext = {
  status?: WindowsTaurusRouteStatus;
  setStatus: (status: WindowsTaurusRouteStatus | undefined) => void;
  requestedDeviceId?: string;
  requestDevice: (deviceId: string | undefined) => void;
};

const TaurusRoutesContext = createContext<RoutesContext>({
  setStatus: () => undefined,
  requestDevice: () => undefined,
});

export const useTaurusRoutes = () => useContext(TaurusRoutesContext);

export function useTaurusUsb(serialNumber?: string) {
  const { status, requestDevice } = useTaurusRoutes();
  if (isRemoteSession || !status?.supported || !status.hasOtherDefaultRoute || !serialNumber)
    return undefined;
  const matches = status.adapters.filter(
    adapter => adapter.serialNumber.toUpperCase() === serialNumber.toUpperCase(),
  );
  if (matches.length !== 1 || !matches[0].confirmedTaurus || !matches[0].deviceId) return undefined;
  const [adapter] = matches;
  const needsProtection =
    status.platform === 'win32'
      ? adapter.protection === 'missing'
      : status.platform === 'linux' &&
        (adapter.protection !== 'enabled' || adapter.defaultRoutes.length > 0);
  return {
    needsProtection,
    // Keep an existing scheduled task or Netplan rule removable even after protection takes effect.
    managed: adapter.autoEnabled === true,
    open: () => requestDevice(adapter.deviceId),
  };
}

export default function TaurusRoutesProvider({ children }: PropsWithChildren) {
  const [status, setStatus] = useState<WindowsTaurusRouteStatus>();
  const [requestedDeviceId, requestDevice] = useState<string>();
  const value = useMemo(
    () => ({ status, setStatus, requestedDeviceId, requestDevice }),
    [status, requestedDeviceId],
  );
  return <TaurusRoutesContext.Provider value={value}>{children}</TaurusRoutesContext.Provider>;
}
