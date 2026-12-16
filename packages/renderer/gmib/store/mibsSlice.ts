import type { PayloadAction } from '@reduxjs/toolkit';
import { createEntityAdapter, createSlice } from '@reduxjs/toolkit';

import type { ExternalMibInfo } from '/@common/externalMib';
import type { ValueType } from '/@common/helpers';

export interface PropMetaInfo {
  id: number;
  displayName: string;
  isReadable: boolean;
  isWritable: boolean;
  type: string;
  simpleType: string;
  category?: string;
  rank?: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  enumeration?: [string, number][];
  convertFrom?: (value: ValueType) => ValueType;
}

export type MibTypeOption = { name: string; value: string };

export interface MibInfo {
  key: string;
  properties: Record<string, PropMetaInfo>;
  disableBatchReading?: boolean;
}

export const mibsAdapter = createEntityAdapter<MibInfo, string>({ selectId: mib => mib.key });

const mibsSlice = createSlice({
  name: 'mibs',
  initialState: mibsAdapter.getInitialState({
    types: [] as MibTypeOption[],
    external: null as ExternalMibInfo[] | null,
  }),
  reducers: {
    setExternalMibs(state, { payload }: PayloadAction<ExternalMibInfo[] | null>) {
      state.external = payload;
    },
    updateExternalMibs(state, { payload }: PayloadAction<ExternalMibInfo[]>) {
      if (state.external) state.external = payload;
    },
    setMibTypes(state, { payload }: PayloadAction<MibTypeOption[]>) {
      state.types = payload;
    },
    addMib(state, { payload: mib }: PayloadAction<MibInfo>) {
      const entity = state.entities[mib.key];
      if (entity) return;
      mibsAdapter.addOne(state, mib);
    },
    removeMib: mibsAdapter.removeOne,
  },
});

export const { addMib, removeMib, setMibTypes, setExternalMibs, updateExternalMibs } =
  mibsSlice.actions;

export default mibsSlice;
