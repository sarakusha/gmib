import { Box, Stack, Typography } from '@mui/material';
import React from 'react';

import type { ClassicCabinet, ClassicTopologySummary } from '/@common/classicTopology';

type Layout = ClassicTopologySummary['screens'][number];
type Props = {
  current: ClassicTopologySummary;
  target: ClassicTopologySummary;
  targetTitle?: string;
};

const address = (c: ClassicCabinet) => `${c.sender}:${c.port}:${c.receivingCard}`;
const label = (c: ClassicCabinet) =>
  `Контроллер ${c.sender + 1}, порт ${c.port + 1}, карта ${c.receivingCard + 1}`;
const position = (c: ClassicCabinet) =>
  `(${c.x}, ${c.y}) · ${c.width}×${c.height}${c.input == null || c.input === 255 ? '' : ` · DVI ${c.input}`}`;
const portColors = ['#17679a', '#08776e', '#7253a6', '#a14954', '#536c2d', '#9d5130'];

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
                  fill={portColors[(c.port + c.sender * 3) % portColors.length]}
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

const ClassicTopologyPreview: React.FC<Props> = ({ current, target, targetTitle = 'Из SCR' }) => {
  const count = Math.max(current.screens.length, target.screens.length);
  return (
    <>
      {Array.from({ length: count }, (_, index) => {
        const a = current.screens[index];
        const b = target.screens[index];
        if ((a && !a.cabinets) || (b && !b.cabinets)) return null;
        const changes = compare(a?.cabinets ?? [], b?.cabinets ?? []);
        const width = Math.max(a?.width ?? 0, b?.width ?? 0);
        const height = Math.max(a?.height ?? 0, b?.height ?? 0);
        if (!width || !height) return null;
        const props = { changes, width, height };
        return (
          <Stack key={index} spacing={1}>
            {count > 1 && <Typography variant="subtitle2">Экран {index + 1}</Typography>}
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
                gap: 2,
              }}
            >
              <LayoutMap {...props} title="На контроллере" screen={a} />
              <LayoutMap {...props} title={targetTitle} screen={b} />
            </Box>
            <Typography variant="caption" color="text.secondary">
              Цвет — порт. П1 · 2 — вторая карта первого порта.
            </Typography>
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

export default ClassicTopologyPreview;
