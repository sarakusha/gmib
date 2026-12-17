import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useRunCardCalibrationMutation } from '../api/classicConfiguration';

import type { CardCalibrationRequest, CardCalibrationResult } from '/@common/cardCalibration';
import type { ClassicCardProgress, ClassicCardTarget } from '/@common/classicReceivingCard';

import { ConfigurationSection } from './ConfigurationSection';
import ReceivingCardSelection, { receivingCardSelectionKey } from './ReceivingCardSelection';
import TaurusOperationDialog from './TaurusOperationDialog';

export type CalibrationViewState = { selected: Set<string>; result?: CardCalibrationResult };

const statuses = {
  ready: 'Готово',
  'no-topology': 'Схема модулей отсутствует',
  'no-module-flash': 'Память плат не найдена',
  'module-fault': 'Ошибка платы или схемы',
  'no-coefficients': 'Отсутствуют коэффициенты',
  'invalid-coefficients': 'Коэффициенты повреждены',
  unverified: 'Коэффициенты не проверены',
};

const errorMessage = (reason: unknown) => {
  if (reason && typeof reason === 'object') {
    if (
      'status' in reason &&
      (reason.status === 404 || ('originalStatus' in reason && reason.originalStatus === 404))
    )
      return 'Обновите GMIB на узле и мастере до 5.8.1.';
    const data = 'data' in reason ? reason.data : reason;
    if (typeof data === 'string' && data.trim() && !data.trimStart().startsWith('<')) return data;
    if (data && typeof data === 'object' && 'message' in data && typeof data.message === 'string')
      return data.message;
  }
  return 'Не удалось выполнить операцию';
};

const operations = {
  check: 'Проверка плат',
  load: 'Загрузка в оперативную память',
  save: 'Сохранение во флеш-память',
};

const ReceivingCardCalibration: React.FC<{
  path: string;
  connectionId: string;
  revision: string;
  addresses: ClassicCardTarget[];
  disabled: boolean;
  progress?: ClassicCardProgress | null;
  state: CalibrationViewState;
  onChange: (state: CalibrationViewState) => void;
}> = ({ path, connectionId, revision, addresses, disabled, progress, state, onChange }) => {
  const [run] = useRunCardCalibrationMutation();
  const [active, setActive] = useState<CardCalibrationResult['stage']>();
  const [error, setError] = useState<string>();
  const [confirmation, setConfirmation] = useState<string>();
  const request = useRef<symbol | undefined>(undefined);
  const { selected, result } = state;
  const cards = useMemo(
    () => [...new Map(addresses.map(card => [receivingCardSelectionKey(card), card])).values()],
    [addresses],
  );
  const targets = cards.filter(card => selected.has(receivingCardSelectionKey(card)));
  const selectionKey = targets.map(receivingCardSelectionKey).sort().join(',');
  useLayoutEffect(() => {
    setActive(undefined);
    setError(undefined);
    setConfirmation(undefined);
    return () => {
      request.current = undefined;
    };
  }, [path, connectionId, revision, selectionKey]);
  const multipleSenders = cards.some(card => card.sender !== 0);
  const busy = disabled || Boolean(active);
  const readyTargets = new Set(
    result?.cards
      .filter(card => card.flash.status === 'ready')
      .map(card => receivingCardSelectionKey(card.target)),
  );
  const ready =
    targets.length > 0 &&
    result?.cards.length === targets.length &&
    targets.every(card => readyTargets.has(receivingCardSelectionKey(card)));
  const token = ready && result?.token;
  const loadToken = result?.stage === 'check' && token;
  const saveToken = result?.stage === 'load' && token;
  const execute = async (stage: CardCalibrationResult['stage']) => {
    if (busy || request.current || !targets.length) return;
    const device = { path, connectionId, expectedRevision: revision, targets };
    let command: CardCalibrationRequest;
    if (stage === 'check') command = { ...device, stage };
    else if (stage === 'load' && loadToken) command = { ...device, stage, token: loadToken };
    else if (stage === 'save' && saveToken && confirmation === saveToken)
      command = { ...device, stage, token: saveToken, confirmSave: true };
    else return;
    const id = Symbol();
    request.current = id;
    setActive(stage);
    setError(undefined);
    setConfirmation(undefined);
    onChange({ selected });
    try {
      const next = await run(command).unwrap();
      if (request.current === id) onChange({ selected, result: next });
    } catch (reason) {
      if (request.current === id) setError(errorMessage(reason));
    } finally {
      if (request.current === id) {
        request.current = undefined;
        setActive(undefined);
      }
    }
  };
  return (
    <ConfigurationSection
      title="Коррекция с плат"
      help={
        <p>
          До сохранения коэффициенты действуют временно. Загрузите их с плат и проверьте
          изображение.
        </p>
      }
      action={
        cards.length > 1 && (
          <Typography variant="body2">
            Выбрано {targets.length} из {cards.length}
          </Typography>
        )
      }
    >
      <ReceivingCardSelection
        targets={cards}
        selected={selected}
        onChange={next => onChange({ selected: next })}
        disabled={busy}
        selectByPort
      />
      {result?.cards.map(({ target, flash, source }) => (
        <Box
          component="details"
          key={receivingCardSelectionKey(target)}
          sx={{ typography: 'body2', '& summary': { cursor: 'pointer' } }}
        >
          <summary>
            {multipleSenders && `Контроллер ${target.sender + 1}, `}
            {multipleSenders ? 'порт' : 'Порт'} {target.port + 1}, карта {target.receivingCard + 1}{' '}
            ·{' '}
            {flash.status === 'ready'
              ? flash.verification === 'coefficients'
                ? 'Коэффициенты проверены'
                : 'Проверена только память плат'
              : statuses[flash.status]}
            {flash.modules.length > 0 && (
              <>
                {' '}
                · плат с памятью{' '}
                {flash.modules.filter(module => module.status === 'present').length} из{' '}
                {flash.modules.length}
              </>
            )}
          </summary>
          <Typography variant="body2">
            Источник по настройке карты —{' '}
            {source.source === 'module-flash'
              ? 'память плат'
              : source.source === 'receiving-card-flash'
                ? 'память карты'
                : 'неизвестен'}
            .
          </Typography>
          <Box component="ul" sx={{ maxHeight: 180, overflow: 'auto', my: 1, pl: 3 }}>
            {flash.modules.map(module => (
              <li key={`${module.row}/${module.column}`}>
                Ряд {module.row + 1}, столбец {module.column + 1}
                {module.width > 0 &&
                  module.height > 0 &&
                  ` · ${module.width}×${module.height} (${module.x}, ${module.y})`}{' '}
                ·{' '}
                {module.status === 'present'
                  ? 'память найдена'
                  : module.status === 'fault'
                    ? 'ошибка памяти'
                    : 'память отсутствует'}
                {flash.verification === 'coefficients' && module.expectedFlash && (
                  <>
                    {' '}
                    ·{' '}
                    {module.coefficientPresence === 'absent'
                      ? 'коэффициенты отсутствуют'
                      : module.integrity === 'invalid'
                        ? 'коэффициенты повреждены'
                        : module.coefficientPresence === 'present' && module.integrity === 'valid'
                          ? 'коэффициенты проверены'
                          : 'коэффициенты не проверены'}
                  </>
                )}
              </li>
            ))}
          </Box>
        </Box>
      ))}
      {error && <Alert severity="error">{error}</Alert>}
      {result?.stage === 'load' && (
        <Alert severity="info">
          Коэффициенты загружены в оперативную память. Проверьте изображение.
        </Alert>
      )}
      {result?.stage === 'save' && (
        <Alert severity="success">Коэффициенты сохранены во флеш-памяти выбранных карт.</Alert>
      )}
      <Stack direction="row" sx={{ justifyContent: 'flex-end', flexWrap: 'wrap', gap: 1 }}>
        <Button
          variant="outlined"
          disabled={busy || !targets.length}
          onClick={() => void execute('check')}
        >
          Проверить платы
        </Button>
        {loadToken && (
          <Button variant="contained" disabled={busy} onClick={() => void execute('load')}>
            Загрузить с плат
          </Button>
        )}
        {saveToken && (
          <Button variant="contained" disabled={busy} onClick={() => setConfirmation(saveToken)}>
            Сохранить во флеш-память
          </Button>
        )}
      </Stack>
      <Dialog
        open={Boolean(saveToken && confirmation === saveToken)}
        onClose={() => setConfirmation(undefined)}
        aria-labelledby="calibration-save-title"
      >
        <DialogTitle id="calibration-save-title">Сохранить коррекцию?</DialogTitle>
        <DialogContent>
          Коэффициенты будут записаны во флеш-память выбранных карт ({targets.length}).
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmation(undefined)}>Отмена</Button>
          <Button disabled={busy} onClick={() => void execute('save')}>
            Сохранить
          </Button>
        </DialogActions>
      </Dialog>
      <TaurusOperationDialog
        open={Boolean(active)}
        title={
          active && progress?.phase === 'check'
            ? operations.check
            : active
              ? operations[active]
              : ''
        }
        progress={progress?.percent}
      >
        {progress && `Карта ${progress.card} из ${progress.total}`}
      </TaurusOperationDialog>
    </ConfigurationSection>
  );
};

export default ReceivingCardCalibration;
