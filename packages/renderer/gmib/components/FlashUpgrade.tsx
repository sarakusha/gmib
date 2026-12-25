import FolderIcon from '@mui/icons-material/FolderOpen';
import SaveAltIcon from '@mui/icons-material/SaveAlt';
import { Box, Button, FormControl, FormHelperText, IconButton } from '@mui/material';
import React, { memo, useCallback, useState } from 'react';

import { useSelector } from '../store';
import {
  selectAutobrightness,
  selectCurrentDevice,
  selectOverheatProtection,
} from '../store/selectors';
import extendStyled from '../util/extendStyled';
import { KindMap } from '../flashKinds';
import type { Kind } from '../flashKinds';

import { moduleLimit, XMAX } from '/@common/helpers';

import FilenameEllipsis from './FilenameEllipsis';
import FormFieldSet from './FormFieldSet';
import Selector, { type ModuleIndex, validModuleIndex } from './Selector';

const ALL_MODULES_ON_AXIS = 0xff;

const StyledSelector = extendStyled(Selector, { hidden: false })(({ hidden }) => ({
  flex: '0 1 12ch',
  visibility: hidden ? 'hidden' : 'inherit',
}));

const StyledFormHelperText = extendStyled(FormHelperText, { hidden: false })(({ hidden }) => ({
  visibility: hidden ? 'hidden' : 'inherit',
}));

export type Props = {
  kind: Kind;
  onFlash: (kind: Kind | false, filename: string | undefined, moduleSelect?: number) => void;
  hidden?: boolean;
};

export const displayName = (kind: string): string => {
  switch (kind) {
    case 'rbf':
      return 'FPGA';
    case 'ctrl':
      return 'MCU';
    default:
      return kind.toUpperCase();
  }
};

const FlashUpgrade: React.FC<Props> = ({ kind, onFlash, hidden = false }) => {
  const [ext, isModule] = KindMap[kind];
  const [file, setFile] = useState('');
  const [column, setColumn] = useState<ModuleIndex>(0);
  const [row, setRow] = useState<ModuleIndex>(0);
  const { enabled = false } = useSelector(selectOverheatProtection) ?? {};
  const autobrightness = useSelector(selectAutobrightness);
  const { isBusy = 0, props, connected } = useSelector(selectCurrentDevice) ?? {};
  const maxColumn = moduleLimit(props?.maxModulesH, XMAX) - 1;
  const maxRow = moduleLimit(props?.maxModulesV, ALL_MODULES_ON_AXIS) - 1;
  const valid = validModuleIndex(column, maxColumn) && validModuleIndex(row, maxRow);
  const disabled = !connected || enabled || autobrightness || isBusy > 0;
  const selection = () => {
    const x = column === 'all' ? ALL_MODULES_ON_AXIS : column;
    const y = row === 'all' ? ALL_MODULES_ON_AXIS : row;
    return (x << 8) | y;
  };
  const selectFileHandler = useCallback<React.MouseEventHandler<HTMLButtonElement>>(() => {
    const fileNames: string[] | undefined = window.dialogs.showOpenDialogSync({
      title: 'Выбор файла прошивки',
      filters: [
        {
          extensions: [ext],
          name: kind,
        },
      ],
      properties: ['openFile'],
    });
    const firmware = fileNames?.[0];
    if (firmware) {
      setFile(firmware);
    }
  }, [ext, kind, setFile]);
  return (
    <Box
      sx={{
        width: 1,
        p: 1,
        display: hidden ? 'none' : 'block',
      }}
    >
      <FormFieldSet sx={{ width: 1 }} legend={displayName(kind)}>
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <FilenameEllipsis
            filename={file}
            placeholder={`Выберите файл (*.${ext ?? '*'})`}
            sx={{
              flexGrow: 1,
              flexShrink: 1,
              maxWidth: theme => `calc(100% - 48px - ${theme.spacing(1)})`,
              borderRadius: 1,
              marginRight: 1,
            }}
          />
          <IconButton
            aria-label={`upgrade-${kind}`}
            onClick={selectFileHandler}
            size="large"
            sx={{
              flexGrow: 0,
              flexShrink: 0,
            }}
          >
            <FolderIcon />
          </IconButton>
        </Box>
        <Box
          sx={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'flex-end',
            '& > *': {
              margin: 1,
            },
          }}
        >
          <StyledSelector
            label="Столб"
            groupName="Все"
            value={column}
            onChange={setColumn}
            max={maxColumn}
            hidden={!isModule}
          />
          <StyledSelector
            label="Ряд"
            groupName="Все"
            value={row}
            onChange={setRow}
            max={maxRow}
            hidden={!isModule}
          />
          {isModule && (
            <Button
              sx={{
                flex: '0 0 auto',
                marginLeft: 'auto',
              }}
              disabled={disabled || !valid}
              onClick={() => onFlash(false, undefined, selection())}
            >
              Сброс
            </Button>
          )}
          <FormControl sx={{ flexShrink: 0 }}>
            <StyledFormHelperText hidden={!enabled} error margin="dense">
              {'\u26a0'}Защита от перегрева
            </StyledFormHelperText>
            <StyledFormHelperText hidden={!autobrightness} error margin="dense">
              {'\u26a0'}Автояркость
            </StyledFormHelperText>
            <Button
              variant="contained"
              startIcon={<SaveAltIcon />}
              disabled={!file || disabled || (isModule && !valid)}
              onClick={() => onFlash(kind, file, isModule ? selection() : undefined)}
            >
              Прошить
            </Button>
          </FormControl>
        </Box>
      </FormFieldSet>
    </Box>
  );
};
export default memo(FlashUpgrade);
