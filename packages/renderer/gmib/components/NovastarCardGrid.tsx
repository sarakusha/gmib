import { Box, Stack, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import React from 'react';
import type { CabinetInfo } from '/@common/helpers';

import { cabinetAddress } from '/@common/novastarPoll';
import { portStripe } from './novastarPort';

type GridCard = Pick<
  CabinetInfo,
  'sender' | 'port' | 'card' | 'row' | 'column' | 'left' | 'top' | 'working'
>;

export function hasGridPositions(cards: Pick<GridCard, 'column' | 'row'>[]) {
  return (
    cards.every(c => c.column >= 0 && c.row >= 0) &&
    new Set(cards.map(c => `${c.column}:${c.row}`)).size === cards.length
  );
}

export default function NovastarCardGrid<T extends GridCard>({
  cards,
  current,
  pending,
  children,
  model,
  onSelect,
  isSelected,
  actionLabel,
  disabled,
}: {
  cards: T[];
  current?: string;
  pending?: (card: T) => boolean;
  children: (card: T) => React.ReactNode;
  model?: (card: T) => { label: string; title: string } | undefined;
  onSelect?: (card: T) => void;
  isSelected?: (card: T) => boolean;
  actionLabel?: (card: T) => string | undefined;
  disabled?: boolean;
}) {
  // Some devices omit grid coordinates. Keep every address visible in that case.
  const multipleSenders = new Set(cards.map(c => c.sender)).size > 1;
  const positioned = hasGridPositions(cards);
  const columns = positioned ? Math.max(...cards.map(c => c.column)) + 1 : 0;
  return (
    <Box sx={{ overflowX: 'auto' }}>
      <Box
        sx={{
          display: 'grid',
          gap: 0.75,
          gridTemplateColumns: positioned
            ? `repeat(${columns}, minmax(152px, 1fr))`
            : 'repeat(auto-fit, minmax(152px,1fr))',
        }}
      >
        {cards.map(c => {
          const selected = isSelected?.(c);
          const waiting = pending?.(c);
          const active = current != null && current === cabinetAddress(c);
          const identity = model?.(c);
          const action = actionLabel?.(c);
          const offline = c.working === false;
          const stripe = portStripe(c.port, c.sender);
          const intensity = offline ? 0.4 : 1;
          const address = `${multipleSenders ? `К${c.sender + 1} · ` : ''}Порт ${c.port + 1} · Карта ${c.card + 1}`;
          return (
            <Box
              key={`${c.sender}:${c.port}:${c.card}`}
              component={onSelect ? 'button' : 'div'}
              role={onSelect ? undefined : 'group'}
              type={onSelect ? 'button' : undefined}
              disabled={onSelect && disabled}
              aria-pressed={selected}
              aria-busy={active || undefined}
              onClick={onSelect && (() => onSelect(c))}
              aria-label={address}
              aria-description={action ?? identity?.title}
              title={onSelect ? action : `X ${c.left}, Y ${c.top}`}
              sx={{
                ...(positioned && { gridColumn: c.column + 1, gridRow: c.row + 1 }),
                bgcolor: theme =>
                  alpha(
                    stripe.borderColor,
                    (theme.palette.mode === 'dark' ? 0.3 : 0.12) * intensity,
                  ),
                ...(onSelect && {
                  border: 0,
                  textAlign: 'left',
                  font: 'inherit',
                  cursor: disabled ? 'default' : 'pointer',
                  '&:enabled:hover': {
                    bgcolor: theme =>
                      alpha(
                        stripe.borderColor,
                        (theme.palette.mode === 'dark' ? 0.4 : 0.2) * intensity,
                      ),
                  },
                  '&:focus-visible': {
                    outline: '2px solid',
                    outlineColor: 'primary.main',
                    outlineOffset: -2,
                  },
                  ...(selected && {
                    boxShadow: theme => 'inset 0 0 0 2px ' + theme.palette.primary.main,
                  }),
                }),
                ...stripe,
                borderColor: alpha(stripe.borderColor, intensity),
                minHeight: 65,
                ...(waiting && {
                  bgcolor: 'action.hover',
                  borderColor: 'divider',
                }),
                ...(active && {
                  bgcolor: 'action.selected',
                  borderColor: 'primary.main',
                  boxShadow: theme => 'inset 0 0 0 2px ' + theme.palette.primary.main,
                }),
                px: 1.5,
                py: 1,
                color: theme =>
                  offline || (waiting && !active)
                    ? alpha(theme.palette.text.primary, theme.palette.mode === 'dark' ? 0.62 : 0.56)
                    : theme.palette.text.primary,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <Stack
                direction="row"
                sx={{
                  alignItems: 'baseline',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  columnGap: 0.75,
                }}
              >
                <Typography
                  variant="subtitle2"
                  title={onSelect && !action ? `X ${c.left}, Y ${c.top}` : undefined}
                  sx={{ fontWeight: offline ? 400 : 600 }}
                >
                  {address}
                </Typography>
                {identity && (
                  <Typography
                    component="span"
                    title={identity.title}
                    sx={{
                      fontSize: 13,
                      fontWeight: 500,
                      color: theme =>
                        theme.palette.mode === 'dark' ? 'text.primary' : stripe.borderColor,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {identity.label}
                  </Typography>
                )}
              </Stack>
              <Stack
                direction="row"
                useFlexGap
                sx={{
                  flexWrap: 'wrap',
                  columnGap: 1,
                  alignItems: 'center',
                  typography: 'body2',
                  overflowWrap: 'anywhere',
                }}
              >
                {children(c)}
              </Stack>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
