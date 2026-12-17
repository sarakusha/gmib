import { Box, Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';
import React, { useMemo } from 'react';

import type { ClassicCardTarget } from '/@common/classicReceivingCard';

import { portStripe } from './novastarPort';

export const receivingCardSelectionKey = ({ sender, port, receivingCard }: ClassicCardTarget) =>
  `${sender}:${port}:${receivingCard}`;

interface Props {
  targets: ClassicCardTarget[];
  selected: Set<string>;
  onChange: (selection: Set<string>) => void;
  disabled: boolean;
  selectByPort: boolean;
}

const ReceivingCardSelection: React.FC<Props> = ({
  targets,
  selected,
  onChange,
  disabled,
  selectByPort,
}) => {
  const { rows, columns, multipleSenders } = useMemo(() => {
    const groups = new Map<string, ClassicCardTarget[]>();
    for (const card of [...targets].sort(
      (a, b) => a.sender - b.sender || a.port - b.port || a.receivingCard - b.receivingCard,
    )) {
      const key = `${card.sender}:${card.port}`;
      const row = groups.get(key);
      if (row) row.push(card);
      else groups.set(key, [card]);
    }
    const addresses = [...new Set(targets.map(card => card.receivingCard))].sort((a, b) => a - b);
    return {
      rows: [...groups.values()],
      columns: new Map(addresses.map((address, i) => [address, i + 1])),
      multipleSenders: targets.some(card => card.sender !== 0),
    };
  }, [targets]);
  const checkbox = (cards: ClassicCardTarget[], label: string) => {
    const keys = cards.map(receivingCardSelectionKey);
    const count = keys.filter(key => selected.has(key)).length;
    return (
      <Checkbox
        size="small"
        sx={{ p: 0.75 }}
        disabled={disabled}
        checked={count === keys.length}
        indeterminate={count > 0 && count < keys.length}
        slotProps={{ input: { 'aria-label': label } }}
        onChange={event => {
          const next = new Set(selected);
          for (const key of keys) {
            if (event.target.checked) next.add(key);
            else next.delete(key);
          }
          onChange(next);
        }}
      />
    );
  };
  const labelWidth = multipleSenders ? 228 : 114;
  const showPortCheckbox = selectByPort && rows.length > 1;
  return (
    <>
      <Box sx={{ overflowX: 'auto', scrollPaddingInlineStart: labelWidth }}>
        <Stack spacing={0.5} sx={{ width: 'max-content', minWidth: '100%' }}>
          {rows.map(row => {
            const { sender, port } = row[0];
            const label = multipleSenders
              ? `Контроллер ${sender + 1}, порт ${port + 1}`
              : `Порт ${port + 1}`;
            return (
              <Box
                key={`${sender}:${port}`}
                sx={{
                  display: 'grid',
                  gridTemplateColumns: `${labelWidth}px 1fr`,
                  alignItems: 'start',
                }}
              >
                <Box
                  sx={{
                    ...portStripe(port, sender),
                    pl: 0.75,
                    minHeight: 36,
                    whiteSpace: 'nowrap',
                    display: 'flex',
                    alignItems: 'center',
                    position: 'sticky',
                    left: 0,
                    zIndex: 1,
                    bgcolor: 'background.paper',
                  }}
                >
                  {showPortCheckbox ? (
                    <FormControlLabel
                      sx={{ m: 0 }}
                      label={<Typography variant="subtitle2">{label}</Typography>}
                      control={checkbox(row, label)}
                    />
                  ) : (
                    <Typography variant="subtitle2">{label}</Typography>
                  )}
                </Box>
                <Box
                  role="group"
                  aria-label={label}
                  sx={{ display: 'grid', gridTemplateColumns: `repeat(${columns.size}, 100px)` }}
                >
                  {row.map(card => (
                    <FormControlLabel
                      key={receivingCardSelectionKey(card)}
                      sx={{
                        gridColumn: columns.get(card.receivingCard),
                        m: 0,
                        whiteSpace: 'nowrap',
                        minHeight: 36,
                        '& .MuiFormControlLabel-label': { typography: 'body2' },
                      }}
                      label={`Карта ${card.receivingCard + 1}`}
                      control={checkbox([card], `${label}, карта ${card.receivingCard + 1}`)}
                    />
                  ))}
                </Box>
              </Box>
            );
          })}
        </Stack>
      </Box>
      {targets.length > 1 && (
        <FormControlLabel
          sx={{
            m: 0,
            alignSelf: 'flex-start',
            '& .MuiFormControlLabel-label': { typography: 'body2' },
          }}
          label="Все карты"
          control={checkbox(targets, 'Все карты')}
        />
      )}
    </>
  );
};

export default ReceivingCardSelection;
