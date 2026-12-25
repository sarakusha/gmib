import { Button, Checkbox, FormControlLabel, Stack } from '@mui/material';
import { enqueueSnackbar } from 'notistack';
import React from 'react';

import { isLocalUsbPath } from '/@common/novastar';
import { supportsFeature } from '/@common/capabilities';
import { isRemoteSession, version as remoteVersion } from '/@common/remote';
import type { Screen } from '/@common/video';
import { useNovastars } from '../api/novastar';
import { useScreens, useSetScreenUsbMutation } from '../api/screens';
import { useSelector } from '../store';
import { selectDisableNet, selectSessionVersion } from '../store/selectors';

import FormFieldSet from './FormFieldSet';

type Props = { screen: Screen; readonly: boolean };

const UsbSelection: React.FC<Props> = ({ screen, readonly }) => {
  const { novastars, isUninitialized } = useNovastars();
  const { screens = [] } = useScreens();
  const [save, { isLoading }] = useSetScreenUsbMutation();
  const disableNet = useSelector(selectDisableNet);
  const controllers = new Map(
    (novastars ?? [])
      .filter(item => item.isSerial && isLocalUsbPath(item.path))
      .map(item => [item.path, item]),
  );
  const selected = screen.usbControllers ?? [];
  const paths = new Set([...controllers.keys(), ...selected]);
  if (isUninitialized || (!paths.size && !screen.usbControllers)) return null;

  const others = screens.some(item => item.id !== screen.id && item.usbControllers !== undefined);
  const automatic = disableNet && !others && screen.usbControllers === undefined;
  const disabled = readonly || isLoading;
  const submit = async (next: string[] | null) => {
    try {
      await save({ id: screen.id, paths: next }).unwrap();
    } catch (error) {
      window.log('NovaStar: не удалось сохранить привязку USB', error);
      enqueueSnackbar('Не удалось сохранить привязку USB', { variant: 'error' });
    }
  };

  return (
    <FormFieldSet
      fullWidth
      sx={{ my: 1 }}
      legend="Яркость контроллеров NovaStar по USB"
      helper={
        automatic
          ? 'Сейчас задействованы все порты. Первый выбор включит ручную привязку для всех экранов.'
          : 'Выберите порты этого экрана. Для общего контроллера действует меньшая яркость.'
      }
    >
      <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        {[...paths].map(path => {
          const device = controllers.get(path);
          const checked = selected.includes(path);
          const name = [device?.info?.name, path, !device?.connected && 'Нет связи']
            .filter(Boolean)
            .join(' · ');
          return (
            <FormControlLabel
              key={path}
              label={name}
              control={
                <Checkbox
                  checked={checked}
                  disabled={disabled || (!checked && !device?.connected)}
                  onChange={() =>
                    void submit(
                      checked ? selected.filter(item => item !== path) : [...selected, path],
                    )
                  }
                />
              }
            />
          );
        })}
        {screen.usbControllers !== undefined && (
          <Button type="button" size="small" disabled={disabled} onClick={() => void submit(null)}>
            {disableNet && !others ? 'Вернуть автоматический выбор' : 'Сбросить настройку'}
          </Button>
        )}
      </Stack>
    </FormFieldSet>
  );
};
const ScreenUsbControllers: React.FC<Props> = props => {
  const version = useSelector(selectSessionVersion) ?? remoteVersion;
  return supportsFeature('novastarUsbBrightness', version, isRemoteSession) ? (
    <UsbSelection {...props} />
  ) : null;
};

export default ScreenUsbControllers;
