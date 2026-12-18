import { createEntityAdapter } from '@reduxjs/toolkit';
import type { EntityState, Middleware, MiddlewareAPI } from '@reduxjs/toolkit';
import { createApi } from '@reduxjs/toolkit/query/react';
import debugFactory from 'debug';

import { isTaurusPath } from '/@common/novastar';
import type { Novastar, Screen, ScreenId, TaurusDisplayMode } from '/@common/novastar';
import type {
  TaurusConfigurationState,
  TaurusFirmwareApplyRequest,
  TaurusFirmwareApplyResult,
  TaurusNcpApplyRequest,
  TaurusNcpApplyResult,
  TaurusNcpInspection,
  TaurusNcpSaveRequest,
  TaurusScrInspection,
} from '/@common/taurusConfiguration';
import type { CabinetInfo } from '/@common/helpers';
import { NovastarSelector, reIPv4 } from '/@common/helpers';
import { supportsFeature } from '/@common/capabilities';
import { host, isRemoteSession, port, version as remoteVersion } from '/@common/remote';

import { type SetStateAction, useEffect, useState } from 'react';

import baseQuery from '../../common/authBaseQuery';
import createDebouncedAsyncThunk from '../../common/createDebouncedAsyncThunk';
import schedulerApi from './scheduler';
import screenApi from './screens';
import { connectNovastarEvents } from './novastarConnection';
import type { AppDispatch, AppThunk, AppThunkConfig, RootState } from '../store';
import {
  setBroadcastDetected,
  setCurrentDevice,
  setGmibDiscoveryBlocked,
} from '../store/currentSlice';
import { selectCurrentDeviceId } from '../store/selectors';
import { pushSensorValue } from '../store/sensorsSlice';
import {
  addCabinetInfo,
  clearNetworkTelemetry,
  finishNovastarTelemetry,
  startNovastarTelemetry,
} from '../store/telemetrySlice';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:nova`);

let novastarEnabled = false;

export const hasNovastar = () => novastarEnabled;

const initializeNovastar = window.initializeNovastar().then(value => {
  if (value !== novastarEnabled) {
    novastarEnabled = value;
  }
  return value;
});

const useNovastarEnabled = (): boolean => {
  const [enabled, setEnabled] = useState(novastarEnabled);

  useEffect(() => {
    let active = true;
    void initializeNovastar.then(value => {
      if (active) setEnabled(value);
    });
    return () => {
      active = false;
    };
  }, []);

  return enabled;
};

// window.config.get('announce').then(announce => {
//   console.log('ANNOUNCE', announce);
//   if (
//     announce &&
//     typeof announce === 'object' &&
//     import.meta.env.VITE_ANNOUNCE_NOVASTAR in announce
//   ) {
//     novastarEnabled = !!announce[import.meta.env.VITE_ANNOUNCE_NOVASTAR];
//   }
// });

// const secret = window.identify.getSecret();

const adapter = createEntityAdapter<Novastar, string>({
  selectId: ({ path }) => path,
  sortComparer: (a, b) => a.path.localeCompare(b.path),
});

export type ScreenParam<K extends keyof Screen = keyof Screen> = ScreenId & {
  name: K;
  value: Screen[K];
};

export type ScreenBrightness = ScreenId & {
  value: number;
  persist?: boolean;
};

export const {
  selectAll: selectNovastars,
  selectById: selectNovastar,
  selectIds: selectNovastarIds,
} = adapter.getSelectors();

export const selectSerials = (state: EntityState<Novastar, string>): Novastar[] =>
  selectNovastars(state).filter(item => item.isSerial);

// Allow for a master election, but bound both steps of a refresh even on older hosts.
const discoveryTimeoutMs = 20_000;

type NovastarSnapshot = EntityState<Novastar, string> & {
  masterAddress?: string;
  masterIssue?: { kind: 'auth' | 'unavailable'; address: string };
};

const isHostPort = (address: string): boolean => {
  const match = /^(\d+\.\d+\.\d+\.\d+):(\d{1,5})$/.exec(address);
  return !!match && reIPv4.test(match[1]) && +match[2] > 0 && +match[2] <= 65535;
};

const novastarApi = createApi({
  baseQuery,
  reducerPath: 'novastarApi',
  tagTypes: ['TaurusConfiguration'],
  endpoints: build => ({
    getNovastars: build.query<NovastarSnapshot, void>({
      queryFn: async (_, api, _extraOptions, query) => {
        const result = await query({
          url: 'novastar',
          // Also bypass cached access headers from older GMIB hosts.
          cache: 'no-store',
          timeout: discoveryTimeoutMs,
          responseHandler: 'content-type',
        });
        if (result.error) return { error: result.error, meta: result.meta };
        if (!Array.isArray(result.data)) return { error: { status: 502, data: undefined } };
        const data: NovastarSnapshot = adapter.addMany(adapter.getInitialState(), result.data);
        const version = (api.getState() as RootState).config?.version ?? remoteVersion;
        if (supportsFeature('novastarLocalUsb', version, isRemoteSession)) {
          const headers = result.meta?.response?.headers;
          const kind = headers?.get('x-novastar-status');
          const address = headers?.get('x-from');
          if (address && (kind === 'auth' || kind === 'unavailable')) {
            return { data: { ...data, masterIssue: { kind, address } } };
          }
          if (!address && kind === 'master') return { data: { ...data, masterAddress: 'local' } };
          if (!kind && address && isHostPort(address)) {
            return { data: { ...data, masterAddress: address } };
          }
        }
        return { data };
      },
    }),
    reload: build.mutation<Novastar, string>({
      query: path => ({
        url: 'novastar/reload',
        method: 'POST',
        body: { path },
      }),
    }),
    setMapping: build.mutation<void, { path: string; enabled: boolean; connectionId?: string }>({
      queryFn: async (body, api, _extraOptions, query) => {
        const version = (api.getState() as RootState).config?.version ?? remoteVersion;
        const taurus = isTaurusPath(body.path);
        if (
          (taurus && !body.connectionId) ||
          !supportsFeature(taurus ? 'taurusMapping' : 'novastarMapping', version, isRemoteSession)
        ) {
          return { error: { status: 404, data: undefined } };
        }
        const { error } = await query({
          url: taurus ? 'novastar/taurus/mapping' : 'novastar/mapping',
          method: 'PUT',
          body,
          responseHandler: 'text',
        });
        return error ? { error } : { data: undefined };
      },
      async onQueryStarted({ path, enabled }, { dispatch, getState, queryFulfilled }) {
        const getDevice = () =>
          novastarApi.endpoints.getNovastars.select()(getState() as RootState).data?.entities[path];
        const device = getDevice();
        try {
          await queryFulfilled;
        } catch {
          return;
        }
        if (!device?.connected || getDevice() !== device) return;
        // Acknowledge locally when the matching change has not reached this client yet.
        dispatch(
          novastarApi.util.updateQueryData('getNovastars', undefined, draft => {
            adapter.updateOne(draft, { id: path, changes: { mappingEnabled: enabled } });
          }),
        );
      },
    }),
    discover: build.mutation<void, void>({
      query: () => ({
        url: 'novastar/discover',
        method: 'POST',
        timeout: discoveryTimeoutMs,
      }),
    }),
    loginTaurus: build.mutation<void, { path: string; password: string }>({
      query: body => ({
        url: 'novastar/taurus/login',
        method: 'POST',
        body,
      }),
    }),
    setTaurusDisplayMode: build.mutation<void, { path: string; mode: TaurusDisplayMode }>({
      query: body => ({
        url: 'novastar/taurus/video-mode',
        method: 'PUT',
        body,
      }),
    }),
    getTaurusScreenConfiguration: build.query<TaurusConfigurationState, string>({
      query: path => ({
        url: `novastar/taurus/configuration?path=${encodeURIComponent(path)}`,
      }),
      providesTags: (_result, _error, path) => [{ type: 'TaurusConfiguration', id: path }],
    }),
    inspectTaurusScreenConfiguration: build.mutation<
      TaurusScrInspection,
      { path: string; filename: string }
    >({
      query: body => ({
        url: 'novastar/taurus/configuration/inspect',
        method: 'POST',
        body,
      }),
    }),
    applyTaurusScreenConfiguration: build.mutation<
      TaurusConfigurationState,
      { path: string; filename: string }
    >({
      query: body => ({
        url: 'novastar/taurus/configuration/apply',
        method: 'POST',
        body,
      }),
      invalidatesTags: (_result, _error, { path }) => [{ type: 'TaurusConfiguration', id: path }],
    }),
    restoreTaurusScreenConfiguration: build.mutation<TaurusConfigurationState, string>({
      query: path => ({
        url: 'novastar/taurus/configuration/restore',
        method: 'POST',
        body: { path },
      }),
      invalidatesTags: (_result, _error, path) => [{ type: 'TaurusConfiguration', id: path }],
    }),
    inspectTaurusNcpConfiguration: build.mutation<
      TaurusNcpInspection,
      { path: string; filename: string }
    >({
      query: body => ({
        url: 'novastar/taurus/ncp/inspect',
        method: 'POST',
        body,
      }),
    }),
    applyTaurusNcpConfiguration: build.mutation<TaurusNcpApplyResult, TaurusNcpApplyRequest>({
      query: body => ({
        url: 'novastar/taurus/ncp/apply',
        method: 'POST',
        body,
      }),
    }),
    saveTaurusNcpConfiguration: build.mutation<{ filename: string }, TaurusNcpSaveRequest>({
      query: body => ({
        url: 'novastar/taurus/ncp/save',
        method: 'POST',
        body,
      }),
    }),
    applyTaurusFirmware: build.mutation<TaurusFirmwareApplyResult, TaurusFirmwareApplyRequest>({
      query: body => ({
        url: 'novastar/taurus/ncp/firmware/apply',
        method: 'POST',
        body,
      }),
    }),
    startTelemetry: build.mutation<void, { path: string; selectors?: NovastarSelector[] }>({
      query: ({
        path,
        selectors = [
          NovastarSelector.Temperature,
          NovastarSelector.Voltage,
          NovastarSelector.FPGA_Version,
          NovastarSelector.MCU_Version,
        ],
      }) => ({
        url: 'novastar/telemetry/start',
        method: 'POST',
        body: { path, selectors },
      }),
    }),
    cancelTelemetry: build.mutation<void, string>({
      query: path => ({
        url: 'novastar/telemetry/cancel',
        method: 'POST',
        body: { path },
      }),
    }),
    updateScreens: build.mutation<void, ScreenParam>({
      query: ({ name, ...other }) => ({
        url: `novastar/screens/${name}`,
        method: 'PUT',
        body: other,
      }),
    }),
    setBrightness: build.mutation<void, ScreenBrightness>({
      query: arg => ({
        url: 'novastar/screens/brightness',
        method: 'PUT',
        body: arg,
      }),
    }),
  }),
});

const debouncedUpdateNovastarScreens = createDebouncedAsyncThunk<void, ScreenParam, AppThunkConfig>(
  'novastarApi/updateScreens',
  (update, { dispatch }) => {
    void dispatch(novastarApi.endpoints.updateScreens.initiate(update));
  },
  200,
  { selectId: ({ path, screen, name }) => `${path}[${screen}].${name}` },
);

const updateValue =
  <K extends keyof Screen>(name: K, update: SetStateAction<Screen[K]>) =>
  (prev: Screen): Screen => ({
    ...prev,
    [name]: typeof update !== 'function' ? update : update(prev[name]),
  });

export const updateNovastarScreens = <K extends keyof Screen, S extends number>(
  path: string,
  screen: S,
  name: K,
  update: S extends -1 ? Screen[K] : SetStateAction<Screen[K]>,
): AppThunk => {
  if (screen === -1 && typeof update === 'function')
    throw new Error('Only use the function for a specific screen.');
  return dispatch => {
    const updateScreen = updateValue(name, update);
    dispatch(
      novastarApi.util.updateQueryData('getNovastars', undefined, draft => {
        const prev = selectNovastar(draft, path);
        if (!prev) throw new Error(`Unknown novastar: ${path}`);
        if (!prev.screens) return;
        const screens = prev.screens.map<Screen>((scr, index) =>
          screen === -1 || index === screen ? updateScreen(scr) : scr,
        );
        adapter.updateOne(draft, { id: path, changes: { screens } });
        void dispatch(
          debouncedUpdateNovastarScreens({
            path,
            screen,
            name,
            value: screens[screen !== -1 ? screen : 0]?.[name],
          }),
        );
      }),
    );
  };
};

export const useNovastarIds = () => {
  const enabled = useNovastarEnabled();
  return novastarApi.useGetNovastarsQuery(undefined, {
    skip: !enabled,
    selectFromResult: ({ data, ...other }) => ({
      ids: data && selectNovastarIds(data),
      ...other,
    }),
  });
};

export const useNovastars = () => {
  const enabled = useNovastarEnabled();
  return novastarApi.useGetNovastarsQuery(undefined, {
    skip: !enabled,
    selectFromResult: ({ data, ...other }) => ({
      novastars: data && selectNovastars(data),
      masterAddress: data?.masterAddress ?? data?.masterIssue?.address,
      masterIssue: data?.masterIssue,
      ...other,
    }),
  });
};

export const useNovastar = (path?: string) => {
  const enabled = useNovastarEnabled();
  return novastarApi.useGetNovastarsQuery(undefined, {
    selectFromResult: ({ data, ...other }) => ({
      novastar: data && path ? selectNovastar(data, path) : undefined,
      ...other,
    }),
    skip: !path || !enabled,
  });
};

export const {
  useDiscoverMutation,
  useApplyTaurusFirmwareMutation,
  useApplyTaurusNcpConfigurationMutation,
  useApplyTaurusScreenConfigurationMutation,
  useReloadMutation,
  useSetMappingMutation,
  useGetTaurusScreenConfigurationQuery,
  useInspectTaurusScreenConfigurationMutation,
  useInspectTaurusNcpConfigurationMutation,
  useSaveTaurusNcpConfigurationMutation,
  useLoginTaurusMutation,
  useSetTaurusDisplayModeMutation,
  useRestoreTaurusScreenConfigurationMutation,
  useSetBrightnessMutation,
  useStartTelemetryMutation,
  useCancelTelemetryMutation,
} = novastarApi;

// The master socket carries events for the whole GMIB, including its own USB ports.
// Only import network controller events. In particular, a change must not rename a device.
function isNetworkDeviceEvent(event: string, data: unknown[]): boolean {
  const [first, changes] = data;
  let path: unknown;
  if (event === 'add' || event === 'update' || event === 'screen') {
    const device = first as Partial<Novastar> | undefined;
    if (device?.isSerial) return false;
    path = device?.path;
  } else if (['change', 'remove', 'cabinet', 'telemetry', 'illuminance'].includes(event)) {
    path = first;
    if (event === 'change') {
      const patch = changes as Partial<Novastar> | undefined;
      if (!patch || patch.isSerial || (patch.path !== undefined && patch.path !== path))
        return false;
    }
  }
  return (
    typeof path === 'string' && !path.includes('/') && (isTaurusPath(path) || isHostPort(path))
  );
}

export const sse: Middleware = api => {
  const { getState, dispatch } = api as MiddlewareAPI<AppDispatch, RootState>;
  const evtSource = new EventTarget();
  let network: { address: string; disconnect: () => void } | undefined;
  const onMessage = (e: MessageEvent<string>, fromMaster = false) => {
    try {
      const msg: unknown = JSON.parse(e.data);
      if (
        typeof msg === 'object' &&
        msg !== null &&
        'event' in msg &&
        typeof msg.event === 'string' &&
        'data' in msg &&
        Array.isArray((msg as { data: unknown }).data)
      ) {
        const { event, data } = msg as { event: string; data: unknown[] };
        if (fromMaster && !isNetworkDeviceEvent(event, data)) return;
        evtSource.dispatchEvent(new CustomEvent(event, { detail: data }));
      }
    } catch {
      debug(`unknown event: ${e.data}`);
    }
  };
  const novastarReady = async (path: string) => {
    const source = network;
    // Do not create a permanent query subscription for every push notification.
    await dispatch(
      novastarApi.endpoints.getNovastars.initiate(undefined, { subscribe: false }),
    ).unwrap();
    return source === network || path.startsWith('/');
  };
  evtSource.addEventListener('add', e => {
    void (async () => {
      try {
        const [device] = (e as CustomEvent<[Novastar]>).detail;
        if (!(await novastarReady(device.path))) return;
        dispatch(
          novastarApi.util.updateQueryData('getNovastars', undefined, draft => {
            adapter.addOne(draft, device);
          }),
        );
      } catch (err) {
        console.error(`error while parse args: ${(err as Error).message}`);
      }
    })();
  });
  evtSource.addEventListener('change', e => {
    void (async () => {
      try {
        const [id, changes] = (e as CustomEvent<[string, Partial<Novastar>]>).detail;
        if (!(await novastarReady(id))) return;
        dispatch(
          novastarApi.util.updateQueryData('getNovastars', undefined, draft => {
            adapter.updateOne(draft, { id, changes });
          }),
        );
      } catch (err) {
        console.error(`error while parse args: ${(err as Error).message}`);
      }
    })();
  });
  evtSource.addEventListener('illuminance', e => {
    try {
      const [address, value] = (e as CustomEvent<[string, number]>).detail;
      dispatch(pushSensorValue({ kind: 'illuminance', address, value }));
    } catch (err) {
      console.error(`error while parse args: ${(err as Error).message}`);
    }
  });
  evtSource.addEventListener('remove', e => {
    void (async () => {
      try {
        const [path] = (e as CustomEvent<[string]>).detail;
        if (!(await novastarReady(path))) return;
        dispatch(
          novastarApi.util.updateQueryData('getNovastars', undefined, draft => {
            adapter.removeOne(draft, path);
          }),
        );
        if (selectCurrentDeviceId(getState()) === path) {
          dispatch(setCurrentDevice(undefined));
        }
      } catch (err) {
        console.error(`error while parse args: ${(err as Error).message}`);
      }
    })();
  });
  evtSource.addEventListener('screen', e => {
    void (async () => {
      try {
        dispatch(screenApi.util.invalidateTags([{ type: 'screen', id: 'LIST' }]));
        const detail = (e as CustomEvent<[ScreenId, keyof Screen, never] | undefined>).detail;
        if (!detail) return;
        const [screenId, key, value] = detail;
        if (!screenId || typeof screenId !== 'object') return;
        if (!(await novastarReady(screenId.path))) return;
        dispatch(
          novastarApi.util.updateQueryData('getNovastars', undefined, draft => {
            // const device = selectNovastar(draft, screenId.path);
            const screen = draft.entities[screenId.path]?.screens?.[screenId.screen];
            if (screen) {
              screen[key] = value;
            }
          }),
        );
      } catch (err) {
        console.error(`error while parse args: ${(err as Error).message}`);
      }
    })();
  });
  evtSource.addEventListener('gmibSchedulerJobs', () => {
    dispatch(schedulerApi.util.invalidateTags([{ type: 'gmibScheduler', id: 'LIST' }]));
  });
  evtSource.addEventListener('gmibScheduler', e => {
    window.dispatchEvent(
      new CustomEvent('gmib-scheduler', {
        detail: (e as CustomEvent).detail,
      }),
    );
    dispatch(schedulerApi.util.invalidateTags([{ type: 'gmibScheduler', id: 'LIST' }]));
  });
  evtSource.addEventListener('update', e => {
    void (async () => {
      try {
        const [device] = (e as CustomEvent<[Novastar]>).detail;
        if (!(await novastarReady(device.path))) return;
        dispatch(
          novastarApi.util.updateQueryData('getNovastars', undefined, draft => {
            adapter.setOne(draft, device);
          }),
        );
      } catch (err) {
        console.error(`error while parse args: ${(err as Error).message}`);
      }
    })();
  });
  evtSource.addEventListener('telemetry', e => {
    try {
      const [path, action] = (e as CustomEvent<[string, 'started' | 'finished']>).detail;
      switch (action) {
        case 'started':
          dispatch(startNovastarTelemetry(path));
          break;
        case 'finished':
          dispatch(finishNovastarTelemetry(path));
          break;
        default:
      }
    } catch (err) {
      console.error(`error while parse args: ${(err as Error).message}`);
    }
  });
  evtSource.addEventListener('cabinet', e => {
    try {
      const payload = (e as CustomEvent<[string, CabinetInfo]>).detail;
      dispatch(addCabinetInfo(payload));
    } catch (err) {
      console.error(`error while parse args: ${(err as Error).message}`);
    }
  });
  evtSource.addEventListener('broadcastDetected', e => {
    try {
      const [address] = (e as CustomEvent<[string]>).detail;
      dispatch(setBroadcastDetected(address));
    } catch (err) {
      console.error(`error while parse args: ${(err as Error).message}`);
    }
  });
  evtSource.addEventListener('gmibDiscoveryBlocked', e => {
    try {
      const [warning] = (e as CustomEvent<[{ address: string; commands: string }]>).detail;
      dispatch(setGmibDiscoveryBlocked(warning));
    } catch (err) {
      console.error(`error while parse args: ${(err as Error).message}`);
    }
  });
  let disposed = false;
  const refreshSnapshot = () => {
    void initializeNovastar.then(async enabled => {
      if (!enabled || disposed) return;
      // RTK Query deduplicates even forced requests while a query is pending.
      // Let the pre-reconnect request settle before replacing its snapshot.
      await dispatch(novastarApi.util.getRunningQueryThunk('getNovastars', undefined));
      if (disposed) return;
      // Reconnecting the event stream does not replay missed add/remove events.
      // Force a fresh snapshot without adding a permanent query subscription.
      void dispatch(
        novastarApi.endpoints.getNovastars.initiate(undefined, {
          subscribe: false,
          forceRefetch: true,
        }),
      );
    });
  };
  const watchNetworkMaster = (address?: string) => {
    if (network?.address === address) return;
    if (network && !disposed) dispatch(clearNetworkTelemetry());
    network?.disconnect();
    network = undefined;
    if (!address || disposed) return;
    // The first list can arrive before the master finishes discovering Taurus.
    // Reconcile on open and after reconnect, then follow subsequent changes.
    const disconnect = connectNovastarEvents('ws://' + address, {
      onOpen: refreshSnapshot,
      onMessage: message => {
        if (network?.disconnect === disconnect) onMessage(message, true);
      },
    });
    network = { address, disconnect };
  };
  evtSource.addEventListener('novastarSourceChanged', () => {
    if (!network) dispatch(clearNetworkTelemetry());
    watchNetworkMaster();
    refreshSnapshot();
  });
  const disconnect = connectNovastarEvents(`ws://${host}:${+port + 1}`, {
    onMessage,
    onOpen: refreshSnapshot,
  });
  const dispose = () => {
    disposed = true;
    watchNetworkMaster();
    disconnect();
    window.removeEventListener('pagehide', dispose);
  };
  window.addEventListener('pagehide', dispose, { once: true });
  import.meta.hot?.dispose(dispose);
  return next => action => {
    const result = next(action);
    if (novastarApi.endpoints.getNovastars.matchFulfilled(action)) {
      // A remote operator may have no route to the selected host's own master.
      const { masterAddress } = action.payload;
      watchNetworkMaster(!isRemoteSession && masterAddress !== 'local' ? masterAddress : undefined);
    } else if (novastarApi.util.resetApiState.match(action)) {
      watchNetworkMaster();
    }
    return result;
  };
};

// // TODO: REMOTE
// export const startTelemetry = async (
//   path: string,
//   selectors: NovastarSelector[] = [
//     NovastarSelector.Temperature,
//     NovastarSelector.Voltage,
//     NovastarSelector.FPGA_Version,
//     NovastarSelector.MCU_Version,
//   ],
// ): Promise<boolean> => {
//   const res = await fetch('/api/novastar/telemetry/start', {
//     method: 'POST',
//     headers: {
//       'Content-Type': 'application/json',
//       authorization: `Bearer ${secret}`,
//     },
//     cache: 'no-cache',
//     body: JSON.stringify({ path, selectors }),
//   });
//   return res.ok;
// };

// // TODO: REMOTE
// export const cancelTelemetry = async (path: string): Promise<boolean> => {
//   const res = await fetch('/api/novastar/telemetry/cancel', {
//     method: 'POST',
//     headers: {
//       'Content-Type': 'application/json',
//       authorization: `Bearer ${secret}`,
//     },
//     cache: 'no-cache',
//     body: JSON.stringify({ path }),
//   });
//   return res.ok;
// };

export default novastarApi;
