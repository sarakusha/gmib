import ReloadIcon from '@mui/icons-material/Refresh';
import SaveIcon from '@mui/icons-material/Save';
import SdStorageIcon from '@mui/icons-material/SdStorage';
import LoadIcon from '@mui/icons-material/SystemUpdateAlt';
import { IconButton, Tooltip } from '@mui/material';
import type { DeviceId } from '@nibus/core';
import { enqueueSnackbar } from 'notistack';
import React, { useCallback, useState } from 'react';

import SaveDialog from '../dialogs/SaveDialog';
import { useDispatch, useSelector } from '../store';
import { reloadDevice } from '../store/deviceThunks';
import type { PropTuple } from '../store/devicesSlice';
import { selectCurrentDevice } from '../store/selectors';

import BusyButton from './BusyButton';

const load = async (id: DeviceId, mib: string): Promise<void> => {
  const data = window.dialogs.loadJSON('Загрузить из');
  if (!data) return;
  if (data.$mib !== mib) {
    window.dialogs.showErrorBox('Ошибка загрузки', 'Тип устройства не совпадает');
    return;
  }
  delete data.$mib;
  const setValue = window.nibus.setDeviceValue(id);
  const results = await Promise.allSettled(
    Object.entries(data).map(prop => setValue(...(prop as PropTuple))),
  );
  if (results.some(result => result.status === 'rejected')) {
    enqueueSnackbar('Не все свойства записаны', { variant: 'error' });
  }
};

const saveToStorage = async (id: DeviceId) => {
  try {
    if (await window.nibus.writeToStorage(id)) return;
  } catch (error) {
    window.log('NiBUS: ошибка сохранения настроек', error);
  }
  enqueueSnackbar('Не удалось сохранить настройки', { variant: 'error' });
};

const PropertyGridToolbar: React.FC = () => {
  const device = useSelector(selectCurrentDevice);
  const { id, mib, isBusy = 0 } = device ?? {};
  const dispatch = useDispatch();
  const [saveIsOpen, setSaveOpen] = useState(false);
  const closeSaveDialog = useCallback(() => setSaveOpen(false), []);
  const saveHandler = useCallback(() => setSaveOpen(true), []);
  const reloadHandler = (): void => {
    if (id) void dispatch(reloadDevice(id));
  };
  return (
    <>
      {device?.mib === 'minihost4' && (
        <Tooltip title="Записать все изменения на устройство" enterDelay={1000}>
          <div>
            <IconButton
              color="inherit"
              onClick={() => {
                if (id) void saveToStorage(id);
              }}
              disabled={!mib}
              size="large"
            >
              <SdStorageIcon />
            </IconButton>
          </div>
        </Tooltip>
      )}
      <Tooltip title="Загрузить свойства из файла" enterDelay={1000}>
        <div>
          <IconButton
            color="inherit"
            onClick={() => {
              if (id && mib)
                void load(id, mib).catch(error => {
                  window.log('NiBUS: ошибка загрузки свойств', error);
                  enqueueSnackbar('Не удалось загрузить свойства', { variant: 'error' });
                });
            }}
            disabled={!mib}
            size="large"
          >
            <LoadIcon />
          </IconButton>
        </div>
      </Tooltip>
      <Tooltip title="Сохранить выбранные свойства в файл" enterDelay={1000}>
        <div>
          <IconButton color="inherit" onClick={saveHandler} disabled={!mib} size="large">
            <SaveIcon />
          </IconButton>
        </div>
      </Tooltip>
      <BusyButton
        icon={<ReloadIcon />}
        title="Обновить свойства"
        isBusy={isBusy > 0}
        onClick={reloadHandler}
      />
      <SaveDialog open={saveIsOpen} close={closeSaveDialog} deviceId={id} />
    </>
  );
};

export default React.memo(PropertyGridToolbar);
