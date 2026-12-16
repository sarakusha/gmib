import FolderIcon from '@mui/icons-material/FolderOpen';
import SaveAltIcon from '@mui/icons-material/SaveAlt';
import { Box, Button, IconButton, LinearProgress, Paper, Typography } from '@mui/material';
import { useSnackbar } from 'notistack';
import React, { useRef, useState } from 'react';

import { useSelector } from '../store';
import type { DeviceState } from '../store/devicesSlice';
import { selectFlashing, selectProgress } from '../store/selectors';

import { toErrorMessage } from '/@common/helpers';

import FilenameEllipsis from './FilenameEllipsis';
import FormFieldSet from './FormFieldSet';

type Firmware = Awaited<ReturnType<typeof window.nibus.inspectCharonFirmware>> & {
  filename: string;
};

const description = ({ version, build }: Firmware): string =>
  `версия ${version}${build === undefined ? '' : `, сборка ${build}`}`;

const warning =
  'Шлюз перезагрузится. Не отключайте питание и не закрывайте GMIB до подтверждения обновления.';

// The device tab can disappear when the gateway reboots. Keep progress in the app's snackbar.
const FlashProgress: React.FC<{ address: string }> = ({ address }) => {
  const progress = useSelector(selectProgress);
  return (
    <Box>
      <Typography>
        Charon {address} ·{' '}
        {progress >= 100
          ? 'Ожидание перезагрузки и подтверждения версии…'
          : `Передача прошивки ${Math.floor(progress)}%`}
      </Typography>
      <LinearProgress color="inherit" variant="determinate" value={progress} />
    </Box>
  );
};

type Props = { device: DeviceState; selected: boolean };

const CharonFirmwareTab: React.FC<Props> = ({ device, selected }) => {
  const { address, id, path } = device;
  const target = path ? `Charon ${address} · ${path}` : `Charon ${address}`;
  const { enqueueSnackbar, closeSnackbar } = useSnackbar();
  const flashing = useSelector(selectFlashing);
  const [firmware, setFirmware] = useState<Firmware>();
  const [pending, setPending] = useState<'inspect' | 'flash'>();
  const busy = useRef(false);
  const disabled = flashing || !!pending || !device.connected || device.isBusy > 0;

  const selectFile = async () => {
    if (busy.current || disabled) return;
    const filename = window.dialogs.showOpenDialogSync({
      title: 'Выбор прошивки Charon',
      filters: [{ extensions: ['chr'], name: 'Прошивка Charon' }],
      properties: ['openFile'],
    })?.[0];
    if (!filename) return;
    busy.current = true;
    setFirmware(undefined);
    setPending('inspect');
    try {
      const info = await window.nibus.inspectCharonFirmware(filename);
      setFirmware({ ...info, filename });
    } catch (error) {
      enqueueSnackbar(toErrorMessage(error), { variant: 'error' });
    } finally {
      busy.current = false;
      setPending(undefined);
    }
  };

  const flash = async () => {
    if (busy.current || disabled || !firmware) return;
    if (!window.confirm(`Прошить ${target} (${description(firmware)})?\n\n${warning}`)) return;
    busy.current = true;
    setPending('flash');
    const key = enqueueSnackbar(<FlashProgress address={address} />, { persist: true });
    try {
      await window.nibus.flashCharon({ id, address, path }, firmware.filename, firmware.sha256);
      enqueueSnackbar(`${target} обновлён (${description(firmware)})`, {
        variant: 'success',
      });
    } catch (error) {
      enqueueSnackbar(`${target}. ${toErrorMessage(error)}`, { variant: 'error' });
    } finally {
      closeSnackbar(key);
      busy.current = false;
      setPending(undefined);
    }
  };

  return (
    <Paper hidden={!selected} sx={{ p: 2 }}>
      <FormFieldSet fullWidth legend={target}>
        <Typography variant="body2">Для шлюзов Charon AT32 с прошивкой 2.0 или новее.</Typography>
        <Box sx={{ display: 'flex', alignItems: 'center' }}>
          <FilenameEllipsis
            filename={firmware?.filename}
            placeholder="Выберите файл (*.chr)"
            sx={{ flexGrow: 1 }}
          />
          <IconButton
            aria-label="Выбрать прошивку Charon"
            disabled={disabled}
            onClick={() => void selectFile()}
          >
            <FolderIcon />
          </IconButton>
        </Box>
        {pending === 'inspect' && <Typography>Проверка прошивки…</Typography>}
        {firmware && (
          <>
            <Typography>Прошивка · {description(firmware)}</Typography>
            <Typography variant="caption" sx={{ overflowWrap: 'anywhere' }}>
              SHA-256 · {firmware.sha256}
            </Typography>
          </>
        )}
        <Typography variant="body2" sx={{ my: 2 }}>
          {warning}
        </Typography>
        <Button
          variant="contained"
          startIcon={<SaveAltIcon />}
          disabled={disabled || !firmware}
          onClick={() => void flash()}
        >
          Прошить
        </Button>
      </FormFieldSet>
    </Paper>
  );
};

export default CharonFirmwareTab;
