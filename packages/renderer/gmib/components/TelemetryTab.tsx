import { Box, Paper, Typography } from '@mui/material';
import { styled } from '@mui/material/styles';
import { useSnackbar } from 'notistack';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useToolbar } from '../providers/ToolbarProvider';
import { useDevice, useSelector } from '../store';

import type { Modules } from '/@common/helpers';
import {
  getEnumValues,
  getMinihostGrid,
  Minihost3Selector,
  noop,
  toErrorMessage,
} from '/@common/helpers';

import { selectCurrentDeviceId, selectCurrentTab } from '../store/selectors';

import ModuleInfo from './ModuleInfo';
import Range from './Range';
import type { MinihostTabProps } from './TabContainer';
import TelemetryToolbar from './TelemetryToolbar';

const HRange = styled(Range)(({ theme }) => ({
  gridArea: 'hRange',
  width: '34ch',
  marginBottom: theme.spacing(2),
  marginTop: theme.spacing(2),
  marginLeft: theme.spacing(2),
}));

const VRange = styled(Range)(({ theme }) => ({
  gridArea: 'vRange',
  marginTop: theme.spacing(2),
  marginLeft: theme.spacing(2),
  marginRight: theme.spacing(2),
  height: '40ch',
}));

type Poll = {
  columns: Modules[];
  completed: number;
  total: number;
  loading: boolean;
  lines: number;
  yMin: number;
};

// Firmware versions and chromaticity coordinates each occupy two table rows.
const moduleLines = (selectors: Set<Minihost3Selector>) => {
  const doubleRows = [
    Minihost3Selector.Version,
    Minihost3Selector.RedVertex,
    Minihost3Selector.GreenVertex,
    Minihost3Selector.BlueVertex,
  ].filter(selector => selectors.has(selector));
  return selectors.size + doubleRows.length;
};

const ModuleColumn = React.memo(
  ({ modules, currentY }: { modules: Modules; currentY?: number }) => (
    <Box
      sx={{
        display: 'grid',
        gridAutoRows: '1fr',
        gap: 1,
        minWidth: '7.5rem',
        contentVisibility: 'auto',
        containIntrinsicWidth: 'auto 7.5rem',
      }}
    >
      {modules.map(module => (
        <ModuleInfo key={module.y} {...module} current={module.y === currentY} />
      ))}
    </Box>
  ),
);

const pollTitle = ({ loading, completed, total }: Poll) => {
  if (loading) return 'Опрос модулей';
  return completed === total ? 'Опрос завершён' : 'Опрос прерван';
};

const TelemetryTab: React.FC<MinihostTabProps> = ({ id, selected = false }) => {
  const { mib, props = {}, isBusy = 0 } = useDevice(id) ?? {};
  const { columns, rows, maxColumns, maxRows } = getMinihostGrid(props);
  const [[xMin, xMax], setX] = useState([0, columns - 1]);
  const [[yMin, yMax], setY] = useState([0, rows - 1]);
  const [selectors, setSelectors] = useState(new Set(getEnumValues(Minihost3Selector)));
  const [poll, setPoll] = useState<Poll>();
  const loading = poll?.loading ?? false;
  const request = useRef(0);
  const { enqueueSnackbar } = useSnackbar();

  useEffect(() => {
    setPoll(undefined);
    return () => {
      request.current += 1;
    };
  }, [id]);
  useEffect(() => {
    setX([0, columns - 1]);
  }, [id, columns, maxColumns]);
  useEffect(() => {
    setY([0, rows - 1]);
  }, [id, rows, maxRows]);

  const [dirv, dirh] =
    mib === 'minihost3'
      ? [props.dirv?.value, props.dirh?.value]
      : [props.vinvert?.value, props.hinvert?.value];
  const telemetry = useMemo(() => window.nibus.telemetry(id), [id]);
  const start = useCallback(async () => {
    const run = ++request.current;
    const width = xMax - xMin + 1;
    const height = yMax - yMin + 1;
    const invertV = mib === 'minihost3' ? !dirv : !!dirv;
    const grid = Array.from({ length: width }, (_, col) =>
      Array.from({ length: height }, (_, row) => ({
        x: dirh ? xMax - col : xMin + col,
        y: invertV ? yMax - row : yMin + row,
      })),
    );
    setPoll({
      columns: grid,
      completed: 0,
      total: width * height,
      loading: true,
      yMin,
      lines: mib === 'minihost3' ? moduleLines(selectors) : 2,
    });
    try {
      await telemetry.start({ xMin, yMin, xMax, yMax, selectors: [...selectors] }, module => {
        if (request.current !== run) return;
        const col = dirh ? xMax - module.x : module.x - xMin;
        const row = invertV ? yMax - module.y : module.y - yMin;
        setPoll(prev => {
          if (!prev?.loading) return prev;
          const next = [...prev.columns];
          next[col] = [...next[col]];
          next[col][row] = module;
          return { ...prev, columns: next, completed: prev.completed + 1 };
        });
      });
    } catch (error) {
      if (request.current !== run) return;
      window.log(`Minihost ${id}: ошибка опроса модулей`, toErrorMessage(error));
      enqueueSnackbar('Не удалось опросить модули', { variant: 'error' });
    } finally {
      if (request.current === run) {
        setPoll(prev => prev && { ...prev, loading: false });
      }
    }
  }, [telemetry, xMin, yMin, xMax, yMax, selectors, id, enqueueSnackbar, dirh, dirv, mib]);
  const [, setToolbar] = useToolbar();
  const tab = useSelector(selectCurrentTab);
  const active = useSelector(selectCurrentDeviceId) === id && selected && tab === 'devices';
  const telemetryToolbar = useMemo(
    () => (
      <TelemetryToolbar
        properties={mib === 'minihost3' ? Minihost3Selector : undefined}
        selectors={selectors}
        onSelectorChanged={setSelectors}
        loading={loading}
        isBusy={isBusy > 0}
        start={() => {
          void start();
        }}
        cancel={() => {
          void telemetry.cancel().catch(error => {
            window.log(`Minihost ${id}: ошибка отмены опроса`, toErrorMessage(error));
            enqueueSnackbar('Не удалось отменить опрос', { variant: 'error' });
          });
        }}
      />
    ),
    [mib, selectors, loading, isBusy, start, telemetry, id, enqueueSnackbar],
  );
  useEffect(() => {
    if (active) {
      setToolbar(telemetryToolbar);
      return () => setToolbar(null);
    }
    return noop;
  }, [active, setToolbar, telemetryToolbar]);

  return (
    <Paper
      sx={{
        display: selected ? 'grid' : 'none',
        mb: 1,
        width: 1,
        height: 1,
        gridTemplateColumns: 'auto 1fr',
        gridTemplateRows: 'auto 1fr',
        gridTemplateAreas: `
      "corner hRange"
      "vRange main"
    `,
      }}
    >
      <Paper
        sx={{
          gridArea: 'corner',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          bgcolor: 'grey.100',
          color: 'grey.500',
          m: 0.5,
          '& > *': {
            padding: '2px',
            textAlign: 'center',
          },
          lineHeight: 1,
        }}
      >
        <Box
          sx={{
            borderBottom: 1,
            borderColor: 'white',
          }}
        >
          <Typography
            variant="caption"
            sx={{
              color: 'inherit',
            }}
          >
            <b>
              {xMin}..{xMax}
            </b>
          </Typography>
        </Box>
        <div>
          <Typography
            variant="caption"
            sx={{
              color: 'inherit',
            }}
          >
            <b>
              {yMin}..{yMax}
            </b>
          </Typography>
        </div>
      </Paper>
      <HRange
        min={0}
        max={maxColumns - 1}
        value={[xMin, xMax]}
        valueLabelDisplay="auto"
        onChange={(_, x) => setX(x as [number, number])}
        size="small"
        disabled={loading}
        reverse={!dirh}
      />
      <VRange
        min={0}
        max={maxRows - 1}
        value={[yMin, yMax]}
        valueLabelDisplay="auto"
        onChange={(_, y) => setY(y as [number, number])}
        orientation="vertical"
        size="small"
        disabled={loading}
        reverse={!!dirv}
      />
      <Box
        sx={{
          gridArea: 'main',
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          minWidth: 0,
        }}
      >
        {poll && (
          <>
            <Typography role="status" variant="body2" sx={{ mb: 1, color: 'text.secondary' }}>
              {pollTitle(poll)} · {poll.completed} из {poll.total}
            </Typography>
            <Box sx={{ overflow: 'auto', pb: 1 }}>
              <Box
                sx={{
                  display: 'flex',
                  gap: 1,
                  width: 'max-content',
                  '--module-lines': poll.lines,
                }}
              >
                {poll.columns.map((column, index) => {
                  // Minihost always reads ascending Y, even when the column is displayed upside down.
                  const current = loading && index === Math.floor(poll.completed / column.length);
                  return (
                    <ModuleColumn
                      key={column[0].x}
                      modules={column}
                      currentY={current ? poll.yMin + (poll.completed % column.length) : undefined}
                    />
                  );
                })}
              </Box>
            </Box>
          </>
        )}
      </Box>
    </Paper>
  );
};

export default React.memo(TelemetryTab);
