import CloseIcon from '@mui/icons-material/Close';
import ReplayIcon from '@mui/icons-material/Replay';
import {
  Backdrop,
  Button,
  FormControlLabel,
  LinearProgress,
  Paper,
  Radio,
  RadioGroup,
} from '@mui/material';
import { styled } from '@mui/material/styles';
import Address from '@nibus/core/Address';
import type { DeviceId } from '@nibus/core';
import type { SnackbarAction, SnackbarKey } from 'notistack';
import { useSnackbar } from 'notistack';
import type React from 'react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';

import { useDevice, useSelector } from '../store';
import { enqueueSnackbar as enqueueSnackbarAction } from '../store/flasherSlice';
import { startAppListening } from '../store/listenerMiddleware';
import {
  selectAutobrightness,
  selectCurrentDeviceId,
  selectFlashing,
  selectOverheatProtection,
  selectProgress,
  selectProps,
} from '../store/selectors';
import { FlashKinds, KindMap } from '../flashKinds';
import type { Kind } from '../flashKinds';

import CircularProgressWithLabel from './CircularProgressWithLabel';
import type { Props as FlashUpgradeProps } from './FlashUpgrade';
import FlashUpgrade, { displayName } from './FlashUpgrade';
import FormFieldSet from './FormFieldSet';
import type { MinihostTabProps } from './TabContainer';

const KindFormFieldSet = styled(FormFieldSet)(({ theme }) => ({
  padding: theme.spacing(1),
  borderRadius: theme.shape.borderRadius,
  borderColor: 'rgba(0, 0, 0, 0.23)',
  borderWidth: 1,
  borderStyle: 'solid',
  display: 'block',
  flexDirection: 'row',
  '& ~ &': {
    marginRight: theme.spacing(2),
  },
}));

const RetryModule: React.FC<{ id: DeviceId; retry: () => void }> = ({ id, retry }) => {
  const device = useDevice(id);
  const selected = useSelector(selectCurrentDeviceId) === id;
  const flashing = useSelector(selectFlashing);
  const protection = useSelector(selectOverheatProtection);
  const auto = useSelector(selectAutobrightness);
  const disabled =
    !selected || !device?.connected || device.isBusy > 0 || flashing || protection?.enabled || auto;
  return (
    <Button title="Повторить" disabled={disabled} onClick={retry}>
      <ReplayIcon />
    </Button>
  );
};

const FirmwareTab: React.FC<MinihostTabProps> = ({ id, selected = false }) => {
  const { closeSnackbar, enqueueSnackbar } = useSnackbar();
  const { address } = useDevice(id) ?? {};
  const { bootloader } = useSelector(state => selectProps(state, id, 'bootloader'));
  const isEmpty = Address.empty.equals(address);
  const progress = useSelector(selectProgress);
  const flashing = useSelector(selectFlashing);
  const snacksRef = useRef<SnackbarKey[]>([]);
  const [kind, setKind] = useState<Kind>('rbf');
  const moduleError = useRef(false);
  const closeResults = useCallback(() => {
    snacksRef.current.forEach(key => closeSnackbar(key));
    snacksRef.current = [];
  }, [closeSnackbar]);
  useEffect(() => closeResults, [closeResults, id, kind]);
  const flashHandler = useCallback<FlashUpgradeProps['onFlash']>(
    (currentKind, filename, moduleSelect) => {
      closeResults();
      moduleError.current = false;
      window.nibus.flash(id, currentKind, filename, moduleSelect).catch((err: Error) => {
        if (!moduleError.current) enqueueSnackbar(err.message, { variant: 'error' });
      });
    },
    [id, closeResults, enqueueSnackbar],
  );
  useEffect(() => {
    const createAction =
      (currentKind: Kind, filename: string, moduleSelect: number): SnackbarAction =>
      key => (
        <>
          <RetryModule id={id} retry={() => flashHandler(currentKind, filename, moduleSelect)} />
          <Button title="Закрыть" onClick={() => closeSnackbar(key)}>
            <CloseIcon />
          </Button>
        </>
      );
    return startAppListening({
      actionCreator: enqueueSnackbarAction,
      effect({ payload }) {
        if (payload.id !== id) return;
        const { message, options, kind: currentKind, filename, moduleSelect } = payload;
        if (options?.key !== undefined && !snacksRef.current.includes(options.key)) {
          snacksRef.current.push(options.key);
        }
        const failed = options?.variant === 'error';
        if (failed) moduleError.current = true;
        enqueueSnackbar(
          message,
          failed
            ? { ...options, action: createAction(currentKind, filename, moduleSelect) }
            : options,
        );
      },
    });
  }, [id, flashHandler, closeSnackbar, enqueueSnackbar]);

  const kindHandler = useCallback<React.ChangeEventHandler<HTMLInputElement>>(
    e => setKind(e.target.value as Kind),
    [],
  );
  return (
    <Paper
      sx={{
        p: 1,
        display: selected ? 'block' : 'none',
      }}
    >
      <RadioGroup
        row
        aria-label="firmware kind"
        value={kind}
        onChange={kindHandler}
        sx={{
          '& > fieldset ~ fieldset': {
            ml: 2,
          },
        }}
      >
        {[false, true].map(isModule => (
          <KindFormFieldSet legend={isModule ? 'Модуль' : 'Хост'} key={isModule.toString()}>
            {Object.entries(KindMap)
              .filter(([, [, module]]) => isModule === module)
              .map(([value]) => (
                <FormControlLabel
                  key={value}
                  value={value}
                  control={<Radio />}
                  label={displayName(value)}
                  labelPlacement="top"
                  sx={{ mx: 1 }}
                  disabled={(value === 'mcu' ? !bootloader?.raw : isEmpty) || value === 'fpga'}
                />
              ))}
          </KindFormFieldSet>
        ))}
      </RadioGroup>
      {FlashKinds.map(value => (
        <FlashUpgrade key={value} kind={value} onFlash={flashHandler} hidden={value !== kind} />
      ))}
      <Backdrop
        open={flashing}
        sx={{
          zIndex: theme => theme.zIndex.drawer + 1,
          color: '#fff',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-evenly',
        }}
      >
        <CircularProgressWithLabel color="inherit" value={progress} />
        <LinearProgress variant="determinate" value={progress} sx={{ width: 0.8 }} />
      </Backdrop>
    </Paper>
  );
};

export default memo(FirmwareTab);
