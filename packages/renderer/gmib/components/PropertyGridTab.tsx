import { Box, Paper, Table, TableBody, TableRow } from '@mui/material';
import groupBy from 'lodash/groupBy';
import { enqueueSnackbar } from 'notistack';
import React, { useEffect, useMemo, useState } from 'react';

import { useToolbar } from '../providers/ToolbarProvider';
import { useDevice, useDispatch, useSelector } from '../store';
import { reloadDevice } from '../store/deviceThunks';

import { noop, type ValueType } from '/@common/helpers';

import { selectCurrentTab, selectMibByKey } from '../store/selectors';

import ErrorCard from './ErrorCard';
import PropertyGridToolbar from './PropertyGridToolbar';
import PropertyValueCell from './PropertyValueCell';
import StyledAccordionList from './StyledAccordionList';
import type { MinihostTabProps } from './TabContainer';
import TableCell from './TableCell';

const PropertyGridTab: React.FC<MinihostTabProps> = ({ id, selected = false }) => {
  const { mib, mibKey, error, props, isBusy = 0 } = useDevice(id) ?? {};
  const meta = useSelector(state => selectMibByKey(state, mibKey ?? mib ?? ''));
  const tab = useSelector(selectCurrentTab);
  const active: boolean = selected && tab === 'devices';
  const dispatch = useDispatch();
  const setValue = useMemo(() => {
    const write = window.nibus.setDeviceValue(id);
    return (name: string, value: unknown) => {
      void write(name, value as ValueType).catch(() =>
        enqueueSnackbar('Не удалось записать свойство', {
          variant: 'error',
          preventDuplicate: true,
        }),
      );
    };
  }, [id]);
  const [, setToolbar] = useToolbar();

  useEffect(() => {
    if (active) {
      setToolbar(<PropertyGridToolbar />);
      return () => setToolbar(null);
    }
    return noop;
  }, [active, setToolbar]);

  const categories = useMemo(
    () =>
      meta
        ? groupBy(
            Object.entries(meta.properties).filter(([, { isReadable }]) => isReadable),
            ([, { category }]) => category ?? '',
          )
        : null,
    [meta],
  );

  const [currentCategory, setCurrentCategory] = useState<string>();
  if (!meta || !categories || !props) return null;

  if (error) {
    if (!active) return null;
    return (
      <Box
        sx={{
          display: 'flex',
          width: 1,
          justifyContent: 'center',
          alignItems: 'center',
        }}
      >
        <ErrorCard
          error={error}
          onAction={isBusy > 0 ? undefined : () => void dispatch(reloadDevice(id))}
        />
      </Box>
    );
  }

  return (
    <Box
      sx={{
        px: 1,
        width: 1,
        fontSize: 'body1.fontSize',
        display: selected ? 'block' : 'none',
      }}
    >
      <Paper>
        {Object.entries(categories).map(([category, propNames]) => (
          <StyledAccordionList
            key={category}
            name={category || 'other'}
            title={category}
            component={Table}
            // summaryClasses={summaryClasses}
            expanded={category === '' || currentCategory === category}
            onChange={setCurrentCategory}
          >
            <TableBody>
              {propNames.map(([name, info]) => (
                <TableRow key={name}>
                  <TableCell sx={{ pl: 4 }}>
                    {`${info.displayName}${info.unit && info.isWritable ? ` в ${info.unit}` : ''}`}
                  </TableCell>
                  <PropertyValueCell
                    meta={info}
                    name={name}
                    state={props[name]}
                    onChangeProperty={setValue}
                  />
                </TableRow>
              ))}
            </TableBody>
          </StyledAccordionList>
        ))}
      </Paper>
    </Box>
  );
};

export default React.memo(PropertyGridTab);
