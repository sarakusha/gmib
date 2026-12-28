import type { PayloadAction } from '@reduxjs/toolkit';
import { createEntityAdapter, createSlice } from '@reduxjs/toolkit';

import type { CabinetInfo } from '/@common/helpers';

import type { CabinetPreview, CabinetProgress } from '/@common/novastarPoll';

type NovastarTelemetryResult = {
  path: string;
  telemetry: CabinetInfo[];
  isLoading: boolean;
  preview?: CabinetPreview;
};

const novastarTelemetryAdapter = createEntityAdapter<NovastarTelemetryResult, string>({
  selectId: ({ path }) => path,
});

export const { selectById: selectNovastarTelemetryById } = novastarTelemetryAdapter.getSelectors();

const telemetrySlice = createSlice({
  name: 'telemetry',
  initialState: { novastar: novastarTelemetryAdapter.getInitialState() },
  reducers: {
    clearNetworkTelemetry(state) {
      // The previous master cannot deliver the end of an in-flight measurement.
      // USB telemetry still belongs to this host, even during a new election.
      const network = state.novastar.ids.filter(
        path => !path.includes('/') && !/^COM\d+$/i.test(path),
      );
      novastarTelemetryAdapter.removeMany(state.novastar, network);
    },
    startNovastarTelemetry(state, { payload: path }: PayloadAction<string>) {
      novastarTelemetryAdapter.setOne(state.novastar, { path, telemetry: [], isLoading: true });
    },
    previewNovastarTelemetry(
      state,
      { payload: [path, update] }: PayloadAction<[string, CabinetProgress]>,
    ) {
      const entity = state.novastar.entities[path];
      if (!entity?.isLoading) return;
      if ('layout' in update) entity.preview = update;
      else if (entity.preview) entity.preview.current = update.current;
    },
    addCabinetInfo(state, { payload: [path, info] }: PayloadAction<[string, CabinetInfo]>) {
      const entity = state.novastar.entities[path];
      if (entity) {
        if (!entity.isLoading) return;
        entity.telemetry.push(info);
        if (entity.preview) delete entity.preview.current;
      } else
        novastarTelemetryAdapter.setOne(state.novastar, {
          path,
          telemetry: [info],
          isLoading: true,
        });
    },
    finishNovastarTelemetry(state, { payload: path }: PayloadAction<string>) {
      const entity = state.novastar.entities[path];
      if (!entity) return;
      entity.isLoading = false;
      if (entity.preview) {
        delete entity.preview.current;
        if (entity.telemetry.length === entity.preview.layout.length) delete entity.preview;
      }
    },
  },
});

export const {
  clearNetworkTelemetry,
  startNovastarTelemetry,
  previewNovastarTelemetry,
  addCabinetInfo,
  finishNovastarTelemetry,
} = telemetrySlice.actions;

export default telemetrySlice;
