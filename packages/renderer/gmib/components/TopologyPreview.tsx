import {
  Alert,
  Box,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import React from 'react';

import { portColor } from './novastarPort';

import type { ClassicCabinet, ClassicTopologySummary } from '/@common/classicTopology';

type Layout = ClassicTopologySummary['screens'][number] & { id?: number };
export type TopologyView = { screens: Layout[] };

export const TopologyTable: React.FC<{
  title: string;
  heading?: string | null;
  topology: TopologyView;
}> = ({ title, heading = title, topology }) => (
  <Box>
    {heading && (
      <Typography component="h3" variant="subtitle1">
        {heading}
      </Typography>
    )}
    {topology.screens.length ? (
      <Box sx={{ overflowX: 'auto' }}>
        <Table size="small" aria-label={title} sx={{ '& .MuiTableCell-root': { px: 1 } }}>
          <TableHead>
            <TableRow>
              <TableCell>Экран</TableCell>
              <TableCell>Размер</TableCell>
              <TableCell>Смещение</TableCell>
              <TableCell>Порты</TableCell>
              <TableCell>Карты</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {topology.screens.map((screen, index) => (
              <TableRow key={screen.id ?? index}>
                <TableCell>{(screen.id ?? index) + 1}</TableCell>
                <TableCell>
                  {screen.width}×{screen.height}
                </TableCell>
                <TableCell>
                  {screen.offset ? `${screen.offset.x}, ${screen.offset.y}` : '—'}
                </TableCell>
                <TableCell>{screen.ports.map(port => port + 1).join(', ') || '—'}</TableCell>
                <TableCell>{screen.cards}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>
    ) : (
      <Typography color="text.secondary">Нет настроенных экранов.</Typography>
    )}
  </Box>
);

export function TopologyWarning({ warning }: { warning: string }) {
  const prefix = 'Текущая топология будет заменена. Отличия: ';
  if (!warning.startsWith(prefix)) return <Alert severity="warning">{warning}</Alert>;
  return (
    <Box component="details" sx={{ typography: 'body2', '& summary': { cursor: 'pointer' } }}>
      <summary>Отличия параметров SCR</summary>
      <Box
        component="ul"
        sx={{ maxHeight: 160, overflow: 'auto', overflowWrap: 'anywhere', pl: 3, my: 1 }}
      >
        {warning
          .slice(prefix.length)
          .split('; ')
          .map((line, i) => (
            <li key={i}>{line}</li>
          ))}
      </Box>
    </Box>
  );
}

type Props = {
  current: TopologyView;
  target?: TopologyView;
  targetTitle?: string;
};

const address = (c: ClassicCabinet) => `${c.sender}:${c.port}:${c.receivingCard}`;
const label = (c: ClassicCabinet) =>
  `Контроллер ${c.sender + 1}, порт ${c.port + 1}, карта ${c.receivingCard + 1}`;
const position = (c: ClassicCabinet) =>
  `(${c.x}, ${c.y}) · ${c.width}×${c.height}${c.input == null || c.input === 255 ? '' : ` · DVI ${c.input}`}`;
function compare(before: ClassicCabinet[], after: ClassicCabinet[]) {
  const previous = new Map(before.map(c => [address(c), c]));
  const next = new Map(after.map(c => [address(c), c]));
  const changes = new Map<string, string>();
  for (const [key, a] of previous) {
    const b = next.get(key);
    if (!b) changes.set(key, `${label(a)} — удалена`);
    else if (
      a.x !== b.x ||
      a.y !== b.y ||
      a.width !== b.width ||
      a.height !== b.height ||
      a.input !== b.input
    )
      changes.set(key, `${label(a)} — ${position(a)} → ${position(b)}`);
  }
  for (const [key, b] of next) {
    if (!previous.has(key)) changes.set(key, `${label(b)} — добавлена, ${position(b)}`);
  }
  return changes;
}

function LayoutMap({
  screen,
  title,
  changes,
  width,
  height,
}: {
  screen?: Layout;
  title: string;
  changes: Map<string, string>;
  width: number;
  height: number;
}) {
  const cards = screen?.cabinets ?? [];
  const left = cards.reduce((min, c) => Math.min(min, c.x), Infinity);
  const top = cards.reduce((min, c) => Math.min(min, c.y), Infinity);
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" sx={{ mb: 0.75 }}>
        {title}
      </Typography>
      {!cards.length ? (
        <Typography color="text.secondary">Нет экрана</Typography>
      ) : (
        <svg
          width="100%"
          viewBox={`${left} ${top} ${width} ${height}`}
          role="img"
          aria-label={title}
          style={{ maxHeight: 224, display: 'block', overflow: 'visible' }}
        >
          {cards.map((c, i) => {
            const key = address(c);
            const change = changes.get(key);
            const text = `${c.sender ? `К${c.sender + 1} · ` : ''}П${c.port + 1} · ${c.receivingCard + 1}`;
            const fontSize = Math.min(
              c.height * 0.44,
              c.width / (text.length * 0.72 + 1),
              Math.max(width / 28, height / 15),
            );
            return (
              <g key={`${key}:${i}`}>
                <title>{change ?? `${label(c)} — ${position(c)}`}</title>
                <rect
                  x={c.x}
                  y={c.y}
                  width={c.width}
                  height={c.height}
                  fill={portColor(c.port, c.sender)}
                  stroke="white"
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                />
                <text
                  x={c.x + c.width / 2}
                  y={c.y + c.height / 2}
                  dy="0.35em"
                  fill="white"
                  textAnchor="middle"
                  fontSize={fontSize}
                >
                  {text}
                </text>
              </g>
            );
          })}
          {cards
            .filter(c => changes.has(address(c)))
            .map((c, i) => (
              <rect
                key={i}
                x={c.x}
                y={c.y}
                width={c.width}
                height={c.height}
                fill="none"
                stroke="#ffb300"
                strokeWidth={3}
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
            ))}
        </svg>
      )}
    </Box>
  );
}

const TopologyPreview: React.FC<Props> = ({ current, target, targetTitle = 'Из SCR' }) => {
  const screensById = (view?: TopologyView) =>
    new Map(view?.screens.map((screen, index) => [screen.id ?? index, screen]));
  const before = screensById(current);
  const after = screensById(target);
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort((a, b) => a - b);
  return (
    <>
      {ids.map(index => {
        const a = before.get(index);
        const b = after.get(index);
        if ((a && !a.cabinets) || (b && !b.cabinets)) return null;
        const changes = target
          ? compare(a?.cabinets ?? [], b?.cabinets ?? [])
          : new Map<string, string>();
        const width = Math.max(a?.width ?? 0, b?.width ?? 0);
        const height = Math.max(a?.height ?? 0, b?.height ?? 0);
        if (!width || !height) return null;
        const props = { changes, width, height };
        return (
          <Stack key={index} spacing={1}>
            {ids.length > 1 && <Typography variant="subtitle2">Экран {index + 1}</Typography>}
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
                gap: 2,
              }}
            >
              <LayoutMap
                {...props}
                title={target ? 'На контроллере' : 'Текущая схема'}
                screen={a}
              />
              {target && <LayoutMap {...props} title={targetTitle} screen={b} />}
            </Box>
            {changes.size > 0 && (
              <Box
                component="details"
                sx={{ typography: 'body2', '& summary': { cursor: 'pointer' } }}
              >
                <summary>Изменения в жёлтой рамке ({changes.size})</summary>
                <Box component="ul" sx={{ maxHeight: 160, overflow: 'auto', my: 1, pl: 3 }}>
                  {Array.from(changes, ([key, message]) => (
                    <li key={key}>{message}</li>
                  ))}
                </Box>
              </Box>
            )}
          </Stack>
        );
      })}
    </>
  );
};

export default TopologyPreview;
