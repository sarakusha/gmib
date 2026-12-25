import {
  Box,
  Button,
  MenuItem,
  Paper,
  Select,
  Table,
  TableBody,
  TableRow,
  TextField,
} from '@mui/material';
import { styled } from '@mui/material/styles';
import { ChipTypeEnum } from '@novastar/native/ChipType';
import { DviSelectModeEnum } from '@novastar/native/DviSelectMode';
import type { BrightnessRGBV } from '@novastar/screen';
import { getScreenLocation } from '@novastar/screen/getScreenLocation';
import React, { useEffect } from 'react';

import {
  useLoginTaurusMutation,
  useSetBrightnessMutation,
  useSetTaurusDisplayModeMutation,
} from '../api/novastar';
import { useTaurusUsb } from '../providers/TaurusRoutesProvider';
import { useToolbar } from '../providers/ToolbarProvider';
import { useSelector } from '../store';

import { minmax, noop } from '/@common/helpers';

import { selectCurrentTab } from '../store/selectors';

import DisplayModeSelector from './DisplayModeSelector';
import EditCell from './EditCell';
import NovastarToolbar from './NovastarToolbar';

import type { Novastar, Screen } from '/@common/novastar';

import StyledAccordionList from './StyledAccordionList';
import TableCell from './TableCell';
import useClassicScreenWrite from './useClassicScreenWrite';

const brightProps: Readonly<Record<keyof BrightnessRGBV, string>> = {
  overall: 'Яркость',
  red: 'Уровень красного',
  green: 'Уровень зеленого',
  blue: 'Уровень синего',
  vRed: 'Уровень вирт. красного',
};

const channels = Object.keys(brightProps) as (keyof BrightnessRGBV)[];

const itemStyle = { pl: 0.5, pr: 2 };

const ValueCell = styled(TableCell)(
  ({ theme }) => `
  padding-left: ${theme.spacing(0.5)};
  padding-right: ${theme.spacing(2)};
`,
);

const NameCell = styled(TableCell)(
  ({ theme }) => `
  padding-left: ${theme.spacing(4)};
`,
);

const screenName = (index = 0) => `${index}`;

const WriteErrorRow = ({ message }: { message?: string }) =>
  message ? (
    <TableRow>
      <ValueCell colSpan={2} sx={{ py: 0.5, maxWidth: 0 }}>
        <Box
          role="alert"
          title={message}
          sx={{
            color: 'error.main',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            fontSize: '0.8125rem',
          }}
        >
          {message}
        </Box>
      </ValueCell>
    </TableRow>
  ) : null;

function ClassicParameterRows({
  path,
  index,
  screen,
  connected,
}: {
  path: string;
  index: number;
  screen: Screen;
  connected: boolean;
}) {
  const name = screenName(index);
  const rgbv = useClassicScreenWrite(path, index, 'rgbv', screen.rgbv);
  const gamma = useClassicScreenWrite(path, index, 'gamma', screen.gamma);
  const mode = useClassicScreenWrite(path, index, 'mode', screen.mode);

  return (
    <>
      {channels.map(channel => (
        <TableRow key={channel}>
          <NameCell>
            {channel === 'overall' && rgbv.value != null
              ? `${brightProps[channel]} (${Math.round((rgbv.value.overall * 100) / 2.55) / 100}%)`
              : brightProps[channel]}
          </NameCell>
          <EditCell
            name={`${name}:${channel}`}
            sx={itemStyle}
            type="number"
            min={0}
            max={255}
            align="right"
            value={rgbv.value?.[channel] ?? ''}
            dirty={rgbv.dirty && rgbv.value?.[channel] !== screen.rgbv?.[channel]}
            onChangeProperty={(_, value) => {
              const level = minmax(255, Number(value));
              rgbv.edit(previous => ({ ...previous, [channel]: level }));
            }}
            disabled={screen.rgbv == null || !connected}
          />
        </TableRow>
      ))}
      <WriteErrorRow message={rgbv.error} />
      <TableRow>
        <NameCell>Гамма</NameCell>
        <EditCell
          name={name}
          sx={itemStyle}
          type="number"
          min={1}
          max={4}
          step={0.1}
          align="right"
          value={gamma.value ?? ''}
          dirty={gamma.dirty}
          onChangeProperty={(_, value) => gamma.edit(() => Number(value))}
          disabled={screen.gamma == null || !connected}
        />
      </TableRow>
      <WriteErrorRow message={gamma.error} />
      <TableRow>
        <NameCell>Режим</NameCell>
        <ValueCell>
          <DisplayModeSelector
            variant="standard"
            fullWidth
            value={mode.value ?? ''}
            name={name}
            onChange={event => {
              const value = Number(event.target.value);
              mode.edit(() => value);
            }}
            disabled={screen.mode == null || !connected}
          />
        </ValueCell>
      </TableRow>
      <WriteErrorRow message={mode.error} />
    </>
  );
}

const TAURUS_BRIGHTNESS_DEBOUNCE_MS = 750;

const getTaurusLoginError = (error: unknown): string => {
  if (
    typeof error === 'object' &&
    error !== null &&
    'data' in error &&
    typeof error.data === 'string'
  ) {
    return error.data;
  }
  return 'Не удалось войти в Taurus';
};

function brightnessError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object') {
    if ('data' in error && typeof error.data === 'string') {
      const message = error.data.trim();
      if (message && !message.startsWith('<')) return message;
    }
    if ('status' in error && error.status === 'FETCH_ERROR') return 'Нет связи с сервером GMIB';
    if ('status' in error && error.status === 'TIMEOUT_ERROR')
      return 'Сервер GMIB не ответил вовремя';
  }
  return 'Сервер GMIB не подтвердил запись';
}

const TaurusBrightnessRows: React.FC<{
  path: string;
  taurus: NonNullable<Novastar['taurus']>;
}> = ({ path, taurus }) => {
  const { authenticated, brightness } = taurus;
  const [setBrightness] = useSetBrightnessMutation();
  const [confirmed, setConfirmed] = React.useState(brightness);
  const [draft, setDraft] = React.useState<number>();
  const [error, setError] = React.useState<string>();

  useEffect(() => {
    if (brightness !== undefined) setConfirmed(brightness);
  }, [brightness]);

  useEffect(() => {
    if (draft === undefined) return;
    if (!authenticated) {
      setDraft(undefined);
      setError('Нет соединения с Taurus');
      return;
    }
    // Each edit owns its timer and reply, even when a later edit repeats the same value.
    let active = true;
    const timer = window.setTimeout(() => {
      void setBrightness({ path, screen: -1, value: draft, persist: true })
        .unwrap()
        .then(
          () => {
            if (!active) return;
            setConfirmed(draft);
            setDraft(undefined);
          },
          reason => {
            if (!active) return;
            setError(brightnessError(reason));
            setDraft(undefined);
          },
        );
    }, TAURUS_BRIGHTNESS_DEBOUNCE_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [authenticated, draft, path, setBrightness]);

  return (
    <>
      <TableRow>
        <NameCell>Яркость</NameCell>
        {authenticated ? (
          <EditCell
            name="taurusBrightness"
            type="number"
            value={draft ?? confirmed ?? ''}
            min={0}
            max={100}
            step={1}
            unit="%"
            align="right"
            dirty={draft !== undefined}
            onChangeProperty={(_name, value) => {
              if (value === '') return;
              setError(undefined);
              setDraft(minmax(100, Number(value)));
            }}
          />
        ) : (
          <ValueCell align="right">{confirmed === undefined ? '—' : `${confirmed}%`}</ValueCell>
        )}
      </TableRow>
      {error && (
        <TableRow>
          <ValueCell colSpan={2}>
            <Box role="alert" sx={{ color: 'error.main', overflowWrap: 'anywhere' }}>
              Не удалось изменить яркость. {error}
            </Box>
          </ValueCell>
        </TableRow>
      )}
    </>
  );
};

const NovastarDeviceTab: React.FC<{ device: Novastar | undefined; selected?: boolean }> = ({
  device,
  selected = false,
}) => {
  const usb = useTaurusUsb(device?.taurus?.serialNumber);
  const [, setToolbar] = useToolbar();
  const tab = useSelector(selectCurrentTab);
  const active = selected && tab === 'devices' && device !== undefined;
  const path = device?.path;
  useEffect(() => {
    if (active) {
      setToolbar(<NovastarToolbar />);
      return () => setToolbar(null);
    }
    return noop;
  }, [active, setToolbar, path]);
  const [currentScreen, setCurrentScreen] = React.useState<string | undefined>(screenName());
  const [password, setPassword] = React.useState('');
  const [loginTaurus, { isLoading: isLoggingIn }] = useLoginTaurusMutation();
  const [loginError, setLoginError] = React.useState<string>();
  const [setTaurusDisplayMode, displayModeState] = useSetTaurusDisplayModeMutation();

  if (!device) return null;
  if (device.taurus) {
    const { taurus } = device;
    return (
      <Box sx={{ p: 1, width: 1, fontSize: 'body1.fontSize', display: active ? 'block' : 'none' }}>
        <Paper>
          <StyledAccordionList
            name="taurus"
            title={`${taurus.productName} — ${taurus.aliasName}`}
            component={Table}
            expanded
          >
            <TableBody>
              <TableRow>
                <NameCell>Серийный номер</NameCell>
                <ValueCell align="right">{taurus.serialNumber}</ValueCell>
              </TableRow>
              {usb?.managed && !usb.needsProtection && (
                <TableRow>
                  <NameCell>Защита USB-сети</NameCell>
                  <ValueCell align="right">
                    <Button size="small" onClick={usb.open}>
                      Управление
                    </Button>
                  </ValueCell>
                </TableRow>
              )}
              <TableRow>
                <NameCell>Идентификатор привязки</NameCell>
                <ValueCell align="right">{device.path}</ValueCell>
              </TableRow>
              <TableRow>
                <NameCell>Текущий адрес</NameCell>
                <ValueCell align="right">
                  {taurus.address}:{taurus.port}
                </ValueCell>
              </TableRow>
              <TableRow>
                <NameCell>Платформа</NameCell>
                <ValueCell align="right">{taurus.platform}</ValueCell>
              </TableRow>
              <TableRow>
                <NameCell>Холст</NameCell>
                <ValueCell align="right">
                  {taurus.width}x{taurus.height}
                </ValueCell>
              </TableRow>
              <TaurusBrightnessRows key={device.path} path={device.path} taurus={taurus} />
              <TableRow>
                <NameCell>Режим показа</NameCell>
                <ValueCell align="right">
                  {taurus.authenticated && taurus.displayMode ? (
                    <Select
                      fullWidth
                      size="small"
                      value={taurus.displayMode}
                      disabled={displayModeState.isLoading}
                      onChange={event => {
                        void setTaurusDisplayMode({
                          path: device.path,
                          mode: event.target.value,
                        });
                      }}
                    >
                      <MenuItem value="internal">Встроенный плеер</MenuItem>
                      <MenuItem value="hdmi">HDMI</MenuItem>
                      <MenuItem value="hdmiPreferred">HDMI с возвратом на плеер</MenuItem>
                      <MenuItem value="scheduled">По расписанию Taurus</MenuItem>
                    </Select>
                  ) : (
                    '—'
                  )}
                </ValueCell>
              </TableRow>
              <TableRow>
                <NameCell>Активный источник</NameCell>
                <ValueCell align="right">
                  {taurus.currentVideoSource === 'hdmi'
                    ? 'HDMI'
                    : taurus.currentVideoSource === 'internal'
                      ? 'Встроенный плеер'
                      : '—'}
                </ValueCell>
              </TableRow>
              <TableRow>
                <NameCell>Освещённость</NameCell>
                <ValueCell align="right">
                  {taurus.illuminance === undefined ? '—' : `${taurus.illuminance} лк`}
                </ValueCell>
              </TableRow>
              <TableRow>
                <NameCell>Авторизация</NameCell>
                <ValueCell align="right">{taurus.authenticated ? 'Да' : 'Нет'}</ValueCell>
              </TableRow>
            </TableBody>
          </StyledAccordionList>
          {taurus.passwordRequired && (
            <Box
              component="form"
              sx={{ p: 2, display: 'flex', gap: 1, alignItems: 'flex-start' }}
              onSubmit={event => {
                event.preventDefault();
                setLoginError(undefined);
                void loginTaurus({ path: device.path, password })
                  .unwrap()
                  .then(() => setPassword(''))
                  .catch(error => setLoginError(getTaurusLoginError(error)));
              }}
            >
              <TextField
                label="Пароль Taurus"
                type="password"
                size="small"
                value={password}
                error={Boolean(loginError)}
                helperText={loginError ?? device.error ?? ' '}
                onChange={event => setPassword(event.target.value)}
                autoComplete="current-password"
              />
              <Button type="submit" variant="contained" disabled={!password || isLoggingIn}>
                Войти
              </Button>
            </Box>
          )}
        </Paper>
      </Box>
    );
  }
  if (!device.info) return null;
  const { screens = [], info } = device;
  const locations = screens
    .map(({ info: screenInfo }) => screenInfo && getScreenLocation(screenInfo))
    .map(location => ({
      width: location ? location.rightBottom.x - location.leftTop.x : '-',
      height: location ? location.rightBottom.y - location.leftTop.y : '-',
      x: location?.leftTop.x ?? '-',
      y: location?.leftTop.y ?? '-',
    }));
  return (
    <Box
      sx={{
        p: 1,
        width: 1,
        fontSize: 'body1.fontSize',
        display: active ? 'block' : 'none',
      }}
    >
      <Paper>
        {info && (
          <StyledAccordionList name="common" title={info.name} component={Table} expanded>
            <TableBody>
              <TableRow>
                <NameCell>Серийный номер</NameCell>
                <ValueCell align="right">{info.mac}</ValueCell>
              </TableRow>
              <TableRow>
                <NameCell>Вход</NameCell>
                <ValueCell align="right">
                  {info.dviSelect ? DviSelectModeEnum[info.dviSelect] || 'DVI' : '-'}
                </ValueCell>
              </TableRow>
              <TableRow>
                <NameCell>Сигнал</NameCell>
                <ValueCell align="right">{device.hasDVISignalIn ? 'Да' : 'Нет'}</ValueCell>
              </TableRow>
              <TableRow>
                <NameCell>Выходы</NameCell>
                <ValueCell align="right">{info.portCount}</ValueCell>
              </TableRow>
            </TableBody>
          </StyledAccordionList>
        )}
        {screens.map((screen, index) => {
          const name = screenName(index);
          const loc = locations[index];
          return (
            <StyledAccordionList
              key={name}
              name={name}
              title={`Экран #${index + 1}`}
              component={Table}
              expanded={currentScreen === name}
              onChange={setCurrentScreen}
            >
              <TableBody>
                <TableRow>
                  <NameCell>Чип</NameCell>
                  <ValueCell align="right">
                    {typeof screen.chipType === 'number'
                      ? ChipTypeEnum[screen.chipType].replace('Chip_', '')
                      : 'N/A'}
                  </ValueCell>
                </TableRow>
                <TableRow>
                  <NameCell>Размер</NameCell>
                  {loc && (
                    <ValueCell align="right">
                      {loc.width}x{loc.height}
                    </ValueCell>
                  )}
                </TableRow>
                <TableRow>
                  <NameCell>Отступ</NameCell>
                  {loc && (
                    <ValueCell align="right">
                      {loc.x},{loc.y}
                    </ValueCell>
                  )}
                </TableRow>
                <ClassicParameterRows
                  key={JSON.stringify([
                    device.path,
                    device.configurationId,
                    device.connected,
                    index,
                  ])}
                  path={device.path}
                  index={index}
                  screen={screen}
                  connected={device.connected}
                />
              </TableBody>
            </StyledAccordionList>
          );
        })}
      </Paper>
    </Box>
  );
};

export default NovastarDeviceTab;
