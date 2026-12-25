import Address from '@nibus/core/Address';
import { createEntityAdapter, type EntityState } from '@reduxjs/toolkit';
import { createApi } from '@reduxjs/toolkit/query/react';
import debugFactory from 'debug';
import type { SetStateAction } from 'react';

import baseQuery from '../../common/authBaseQuery';
import createDebouncedAsyncThunk from '../../common/createDebouncedAsyncThunk';

import type { Screen } from '/@common/video';
import { supportsFeature } from '/@common/capabilities';
import { isUsbControllerList } from '/@common/novastar';
import { isRemoteSession, version as remoteVersion } from '/@common/remote';
import { reAddress } from '/@common/config';
import type { ValueType, WithRequiredProp } from '/@common/helpers';
import { notEmpty, toErrorMessage } from '/@common/helpers';

import type { AppThunk, AppThunkConfig, RootState } from '../store';
import { invalidateBrightness } from '../store/configSlice';
import { setCurrentScreen } from '../store/currentSlice';
import { selectCurrentScreenId, selectDevicesByAddress } from '../store/selectors';

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:screen`);

type Location = {
  address: Address;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
};

const safeNumber = (value: string | undefined): number | undefined =>
  value !== undefined ? +value : undefined;

export const parseLocation = (location: string): Location | undefined => {
  const matches = location.match(reAddress);
  if (!matches) return undefined;
  const [, address, l, t, w, h] = matches;
  return {
    address: new Address(address),
    left: safeNumber(l),
    top: safeNumber(t),
    width: safeNumber(w),
    height: safeNumber(h),
  };
};

const getHostParams =
  (screen: Screen) =>
  (expr: string): WithRequiredProp<Location, 'left' | 'top'> | undefined => {
    const location = parseLocation(expr);
    if (!location) return undefined;
    const { left = 0, top = 0, address } = location;
    const width = location.width ?? (screen.width && Math.max(screen.width - left, 0));
    const height = location.height ?? (screen.height && Math.max(screen.height - top, 0));
    return {
      address,
      left: screen.left + left,
      top: screen.top + top,
      width,
      height,
    };
  };

const adapter = createEntityAdapter<Screen, number>({
  selectId: ({ id }) => id,
});

export const {
  selectAll: selectScreens,
  selectById: selectScreen,
  selectTotal: selectTotalScreens,
} = adapter.getSelectors();

const screenApi = createApi({
  baseQuery,
  reducerPath: 'screenApi',
  tagTypes: ['screen', 'address'],
  endpoints: build => ({
    getScreens: build.query<EntityState<Screen, number>, void>({
      query: () => 'screen',
      transformResponse: (response: Screen[]) =>
        adapter.addMany(adapter.getInitialState(), response),
      providesTags: [{ type: 'screen', id: 'LIST' }],
    }),
    createScreen: build.mutation<Screen, string | undefined | void>({
      query: name => ({
        url: 'screen',
        method: 'POST',
        body: { name: name ?? 'Новый экран' },
      }),
      async onQueryStarted(_, { dispatch, queryFulfilled }) {
        const { data } = await queryFulfilled;
        dispatch(
          screenApi.util.updateQueryData('getScreens', undefined, state => {
            adapter.addOne(state, data);
          }),
        );
        dispatch(setCurrentScreen(data.id));
      },
    }),
    deleteScreen: build.mutation<void, number>({
      query: id => ({
        url: `screen/${id}`,
        method: 'DELETE',
      }),
      onQueryStarted(id, { dispatch, queryFulfilled, getState }) {
        const patchResult = dispatch(
          screenApi.util.updateQueryData('getScreens', undefined, state => {
            adapter.removeOne(state, id);
          }),
        );
        const current = selectCurrentScreenId(getState() as RootState);
        if (current === id) {
          dispatch(setCurrentScreen(undefined));
        }
        queryFulfilled.catch(patchResult.undo);
      },
      invalidatesTags: ['address'],
    }),
    setScreenUsb: build.mutation<
      { paths: string[] | null },
      { id: number; paths: string[] | null }
    >({
      async queryFn({ id, paths }, api, _options, query) {
        const version = (api.getState() as RootState).config?.version ?? remoteVersion;
        if (!supportsFeature('novastarUsbBrightness', version, isRemoteSession)) {
          return { error: { status: 404, data: undefined } };
        }
        if (paths !== null && !isUsbControllerList(paths))
          return { error: { status: 400, data: undefined } };
        const { error, data } = await query({
          url: `screen/${id}/usb`,
          method: 'PUT',
          body: { paths },
        });
        if (error) return { error };
        const saved = (data as { paths?: unknown } | undefined)?.paths;
        if (saved !== null && !isUsbControllerList(saved))
          return { error: { status: 502, data: undefined } };
        return { data: { paths: saved } };
      },
      async onQueryStarted({ id }, { dispatch, queryFulfilled }) {
        try {
          const {
            data: { paths },
          } = await queryFulfilled;
          dispatch(
            screenApi.util.updateQueryData('getScreens', undefined, draft => {
              const screen = draft.entities[id];
              if (!screen) return;
              if (paths === null) delete screen.usbControllers;
              else screen.usbControllers = paths;
            }),
          );
        } catch {
          // Keep the last confirmed assignment. The editor reports the error.
        }
      },
    }),
    updateScreen: build.mutation<Screen, Screen>({
      query: ({ usbControllers: _usbControllers, ...screen }) => ({
        url: 'screen',
        method: 'PUT',
        body: screen,
      }),
      async onQueryStarted(screen, { dispatch, queryFulfilled }) {
        try {
          await queryFulfilled;
          if (screen.addresses?.some(address => reAddress.test(address))) {
            setTimeout(() => {
              void dispatch(updateMinihosts(screen.id));
            }, 0);
          }
        } catch {
          void dispatch(screenApi.endpoints.getScreens.initiate());
        }
      },
      invalidatesTags: ['address'],
    }),
    getAddresses: build.query<string[], void>({
      query: () => 'address',
      providesTags: ['address'],
      transformResponse: (response: string[]) =>
        response ? response.map(address => address.replace(/[+-].*$/, '')) : [],
    }),
    reload: build.mutation<void, number>({
      query: id => ({
        url: `/screen/${id}/reload`,
        method: 'PUT',
      }),
    }),
  }),
});

export const {
  useGetScreensQuery,
  useCreateScreenMutation,
  useDeleteScreenMutation,
  useUpdateScreenMutation,
  useSetScreenUsbMutation,
  useGetAddressesQuery,
  useReloadMutation: useReloadScreenMutation,
} = screenApi;

// const debouncedUpdateScreen = createDebouncedAsyncThunk<void, Screen, AppThunkConfig>(
//   'screenApi/pendingUpdateScreen',
//   (screen, { dispatch }) => {
//     dispatch(screenApi.endpoints.updateScreen.initiate(screen));
//   },
//   200,
//   { selectId: screen => screen.id, maxWait: 500 },
// );

export const updateScreen =
  (id: number, update: SetStateAction<Omit<Screen, 'id'>>): AppThunk =>
  dispatch => {
    dispatch(
      screenApi.util.updateQueryData('getScreens', undefined, state => {
        const prev = selectScreen(state, id);
        if (!prev) throw new Error(`Unknown screen id: ${id}`);
        const screen = { id, ...(typeof update === 'function' ? update(prev) : update) };
        adapter.setOne(state, screen);
        if (
          (prev.brightness !== screen.brightness && !screen.brightnessFactor) ||
          prev.brightnessFactor !== screen.brightnessFactor ||
          prev.useExternalKnob !== screen.useExternalKnob
        ) {
          setTimeout(() => dispatch(invalidateBrightness(id)), 0);
        }
        void dispatch(screenApi.endpoints.updateScreen.initiate(screen));
        // dispatch(debouncedUpdateScreen(screen));
      }),
    );
  };

export const useScreens = () =>
  screenApi.useGetScreensQuery(undefined, {
    selectFromResult: ({ data, ...other }) => ({
      screens: data && selectScreens(data),
      ...other,
    }),
    pollingInterval: 15000,
  });

export const useScreen = (id?: number) =>
  screenApi.useGetScreensQuery(undefined, {
    skip: !id,
    selectFromResult: ({ data, ...other }) => ({
      screen: data && id ? selectScreen(data, id) : undefined,
      ...other,
    }),
  });

const selectScreenData = screenApi.endpoints.getScreens.select();

// TODO: проверить, убраны async
export const updateMinihosts = createDebouncedAsyncThunk<void, number, AppThunkConfig>(
  'updateMinihosts',
  (scrId, { getState }) => {
    // debug(`update minihost: ${scrId}`);
    const state = getState();
    const { data: screenData } = selectScreenData(state);
    const screen = screenData && selectScreen(screenData, scrId);
    if (screen && screen.addresses) {
      const {
        addresses,
        moduleWidth,
        moduleHeight,
        rightToLeft = false,
        downToTop = false,
      } = screen;
      const getParams = getHostParams(screen);
      try {
        addresses
          .filter(address => reAddress.test(address))
          .map(getParams)
          .filter(notEmpty)
          .forEach(({ address, left, top, width, height }) => {
            const target = new Address(address);
            const devices = selectDevicesByAddress(state, target);
            devices.filter(notEmpty).forEach(({ id, mib }) => {
              // debug(`initialize ${devAddress}`);
              const setValue = window.nibus.setDeviceValue(id);
              let props: Record<string, ValueType | undefined> = {};
              switch (mib) {
                case 'minihost3':
                  props = {
                    hoffs: left,
                    voffs: top,
                    ...(width && { hres: width }),
                    ...(height && { vres: height }),
                    ...(moduleWidth && { moduleHres: moduleWidth }),
                    ...(moduleHeight && { moduleVres: moduleHeight }),
                    indication: 0,
                    dirh: rightToLeft,
                    dirv: !downToTop,
                  };
                  break;
                case 'minihost_v2.06b':
                  props = {
                    hoffs: left,
                    voffs: top,
                    ...(width && { hres: width }),
                    ...(height && { vres: height }),
                    ...(moduleWidth && { moduleHres: moduleWidth }),
                    ...(moduleHeight && { moduleVres: moduleHeight }),
                    indication: 0,
                    hinvert: rightToLeft,
                    vinvert: !downToTop,
                  };
                  break;
                case 'mcdvi':
                  props = {
                    indication: 0,
                    ...(width && { hres: width }),
                    ...(height && { vres: height }),
                    hofs: left,
                    vofs: top,
                  };
                  break;
                default:
                  break;
              }
              Object.entries(props).forEach(([name, value]) => {
                // debug(`setValue ${name} = ${value}`);
                if (value != null) {
                  void setValue(name, value).catch(error =>
                    debug('Failed to set %s on %s: %O', name, id, error),
                  );
                }
              });
            });
          });
      } catch (err) {
        debug(`error while initialize screen ${screen.name}: ${toErrorMessage(err)}`);
      }
    }
  },
  400,
  {
    selectId: id => id,
    leading: true,
    maxWait: 1000,
  },
);

export default screenApi;
