import DescriptionOutlinedIcon from '@mui/icons-material/DescriptionOutlined';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  List,
  ListItem,
  ListItemText,
  Stack,
  Typography,
} from '@mui/material';

import type { ExternalMibInfo } from '/@common/externalMib';
import DialogTitle from './DialogTitle';

type Props = {
  open: boolean;
  items: ExternalMibInfo[];
  onClose: () => void;
  onImport: () => void;
  onRemove: (name: string) => void;
};

export default function ExternalMibsDialog({ open, items, onClose, onImport, onRemove }: Props) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby="external-mibs-title"
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle id="external-mibs-title" onClose={onClose}>
        Внешние MIB
      </DialogTitle>
      <DialogContent dividers>
        {items.length === 0 ? (
          <Stack spacing={1} sx={{ py: 3, alignItems: 'center', textAlign: 'center' }}>
            <DescriptionOutlinedIcon color="action" fontSize="large" />
            <Typography>Внешние MIB не загружены</Typography>
            <Typography variant="body2" color="text.secondary">
              Загрузите файл MIB с описанием устройства.
            </Typography>
          </Stack>
        ) : (
          <>
            <List disablePadding>
              {items.map(({ name, deviceType, version, builtIn }) => (
                <ListItem key={name} disableGutters divider sx={{ flexWrap: 'wrap', columnGap: 2 }}>
                  <ListItemText
                    sx={{ overflowWrap: 'anywhere' }}
                    primary={name}
                    secondary={`Тип 0x${deviceType.toString(16).toUpperCase().padStart(4, '0')} · Версия MIB ${version || 'не указана'}`}
                  />
                  <Button
                    size="small"
                    color={builtIn ? 'primary' : 'error'}
                    onClick={() => onRemove(name)}
                  >
                    {builtIn ? 'Вернуть встроенное' : 'Удалить'}
                  </Button>
                </ListItem>
              ))}
            </List>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
              После удаления MIB или возврата встроенного описания перезапустите GMIB.
            </Typography>
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={() => onImport()}>Загрузить из файла…</Button>
        <Button onClick={onClose}>Закрыть</Button>
      </DialogActions>
    </Dialog>
  );
}
