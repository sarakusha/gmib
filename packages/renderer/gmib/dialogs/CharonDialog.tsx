import AddIcon from '@mui/icons-material/Add';
import CloseIcon from '@mui/icons-material/Close';
import HelpIcon from '@mui/icons-material/Help';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  Popover,
  TextField,
  Typography,
} from '@mui/material';
import React, { useState } from 'react';

import { type CharonChanges, type CharonEntry, isCharonAddress } from '/@common/charon';

import charonApi from '../api/charon';
import FormFieldSet from '../components/FormFieldSet';
import timeid from '../util/timeid';

type Row = Pick<CharonEntry, 'address' | 'remember'> & { id: string };
type Draft = { original: CharonEntry[]; rows: Row[] };

function statusLabel(entry?: CharonEntry) {
  if (!entry) return 'После сохранения';
  const owner = entry.owner ? ' ' + entry.owner : '';
  switch (entry.status) {
    case 'direct':
      return 'Подключён напрямую';
    case 'relay':
      return 'Через GMIB' + owner;
    case 'busy':
      return entry.owner ? 'Занят клиентом' + owner : 'Занят';
    case 'waiting':
      return 'Ожидание подключения';
  }
}

const grid = {
  display: 'grid',
  gridTemplateColumns: '17ch 1fr 6rem 2rem',
  alignItems: 'center',
  gap: 1,
  px: 1,
  typography: 'body2',
};

const list = charonApi.endpoints.getCharon;

function ManualLegend() {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const label = 'Как подключить Charon по IP';
  return (
    <>
      Пользовательские
      <IconButton
        type="button"
        size="small"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        aria-controls={anchor ? 'charon-help' : undefined}
        onClick={event => setAnchor(event.currentTarget)}
        sx={{ ml: 0.5 }}
      >
        <HelpIcon fontSize="small" />
      </IconButton>
      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'top', horizontal: 'left' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{
          paper: {
            id: 'charon-help',
            role: 'dialog',
            'aria-label': label,
            'aria-describedby': 'charon-help-text',
          },
        }}
      >
        <Typography id="charon-help-text" variant="body2" sx={{ p: 2, maxWidth: 320 }}>
          Нажмите «Сохранить», чтобы подключиться. Без отметки «Запомнить адрес» шлюз останется в
          этом списке до перезапуска GMIB.
        </Typography>
      </Popover>
    </>
  );
}

const CharonDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { data, error } = list.useQueryState(undefined);
  const [save, { error: saveError, isLoading: saving }] = charonApi.useUpdateCharonMutation();
  const unsupported = [error, saveError].some(err => err && 'status' in err && err.status === 404);
  list.useQuerySubscription(undefined, {
    pollingInterval: unsupported ? 0 : 3000,
    refetchOnMountOrArgChange: true,
  });

  // Polling updates connection states while the operator edits a snapshot. Send
  // only the delta so saving cannot erase unrelated changes from another GMIB.
  const [draft, setDraft] = useState<Draft>();
  const original = draft?.original ?? data?.manual ?? [];
  const rows = draft?.rows ?? original.map(entry => ({ ...entry, id: entry.address }));
  const edit = (next: Row[]) => setDraft({ original, rows: next });
  const add = (address = '') => edit([...rows, { id: timeid(), address, remember: false }]);
  const update = (id: string, patch: Partial<Row>) =>
    edit(rows.map(row => (row.id === id ? { ...row, ...patch } : row)));
  const current = new Map(
    [...(data?.discovered ?? []), ...(data?.manual ?? [])].map(entry => [entry.address, entry]),
  );
  const previous = new Map(original.map(entry => [entry.address, entry.remember]));
  const addresses = rows.map(row => row.address.trim());
  const discovered = data?.discovered.filter(entry => !addresses.includes(entry.address)) ?? [];
  const changes: CharonChanges = {
    upsert: rows
      .map(({ remember }, i) => ({ address: addresses[i], remember }))
      .filter(({ address, remember }) => previous.get(address) !== remember),
    remove: [...previous.keys()].filter(address => !addresses.includes(address)),
  };
  const errors = addresses.map(address => {
    if (!isCharonAddress(address)) return 'Введите IPv4-адрес';
    if (addresses.indexOf(address) !== addresses.lastIndexOf(address)) return 'Адрес уже в списке';
    return undefined;
  });
  const disabled = !data || !!error || unsupported || saving;
  const canSave =
    !disabled && !errors.some(Boolean) && !!(changes.upsert.length || changes.remove.length);

  return (
    <Dialog
      open
      fullWidth
      maxWidth="sm"
      onClose={saving ? undefined : onClose}
      aria-labelledby="charon-title"
    >
      <DialogTitle id="charon-title">Список шлюзов Charon</DialogTitle>
      <DialogContent>
        {unsupported ? (
          <Alert severity="info">Этот хост GMIB не поддерживает добавление Charon по IP.</Alert>
        ) : (
          <>
            {error && <Alert severity="error">Не удалось загрузить список Charon.</Alert>}
            {saveError && <Alert severity="error">Не удалось сохранить изменения.</Alert>}
            {!data && !error && <DialogContentText>Получаем список шлюзов…</DialogContentText>}
            {data && (
              <Box
                component="form"
                id="charon-form"
                onSubmit={event => {
                  event.preventDefault();
                  if (canSave)
                    void save(changes).then(result => {
                      if (!result.error) onClose();
                    });
                }}
              >
                <FormFieldSet legend="Найденные в сети" fullWidth>
                  <Box sx={{ ...grid, gridTemplateColumns: '17ch 1fr 2rem' }}>
                    {discovered.length === 0 && (
                      <Typography
                        variant="body2"
                        color="text.secondary"
                        sx={{ gridColumn: '1 / -1', py: 1 }}
                      >
                        Других шлюзов в сети не найдено
                      </Typography>
                    )}
                    {discovered.map(entry => (
                      <React.Fragment key={entry.address}>
                        <span>{entry.address}</span>
                        <span>{statusLabel(entry)}</span>
                        <IconButton
                          title="Добавить в пользовательские"
                          aria-label={'Добавить ' + entry.address}
                          size="small"
                          disabled={disabled}
                          onClick={() => add(entry.address)}
                        >
                          <AddIcon fontSize="small" />
                        </IconButton>
                      </React.Fragment>
                    ))}
                  </Box>
                </FormFieldSet>
                <FormFieldSet legend={<ManualLegend />} sx={{ mt: 2 }} fullWidth>
                  <Box sx={grid}>
                    <Box sx={{ display: 'contents', color: 'primary.main' }}>
                      <span>Адрес</span>
                      <span>Состояние</span>
                      <span>Запомнить адрес</span>
                      <span />
                    </Box>
                    {rows.map(({ id, address, remember }, index) => (
                      <React.Fragment key={id}>
                        <TextField
                          variant="standard"
                          autoFocus={!previous.has(id)}
                          value={address}
                          placeholder="192.168.23.14"
                          disabled={disabled}
                          error={!!address && !!errors[index]}
                          helperText={address && errors[index]}
                          slotProps={{
                            htmlInput: { 'aria-label': 'IPv4-адрес', spellCheck: false },
                          }}
                          onChange={event => update(id, { address: event.target.value })}
                        />
                        <span>{!errors[index] && statusLabel(current.get(addresses[index]))}</span>
                        <Checkbox
                          checked={remember}
                          disabled={disabled}
                          sx={{ justifySelf: 'center' }}
                          slotProps={{
                            input: { 'aria-label': 'Запомнить адрес ' + address },
                          }}
                          onChange={event => update(id, { remember: event.target.checked })}
                        />
                        <IconButton
                          size="small"
                          title="Удалить"
                          aria-label={'Удалить ' + address}
                          disabled={disabled}
                          onClick={() => edit(rows.filter(row => row.id !== id))}
                        >
                          <CloseIcon fontSize="inherit" />
                        </IconButton>
                      </React.Fragment>
                    ))}
                  </Box>
                </FormFieldSet>
              </Box>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        {!unsupported && (
          <>
            <Button
              size="small"
              sx={{ mr: 'auto', ml: 2 }}
              disabled={disabled}
              onClick={() => add()}
            >
              Добавить
            </Button>
            <Button
              size="small"
              type="submit"
              form="charon-form"
              disabled={!canSave}
              variant="contained"
            >
              Сохранить
            </Button>
          </>
        )}
        <Button size="small" disabled={saving} onClick={onClose}>
          {unsupported ? 'Закрыть' : 'Отмена'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default CharonDialog;
