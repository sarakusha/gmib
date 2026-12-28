import log from 'electron-log';
import express, { type Request, type Response } from 'express';

import type { TaurusDisplayMode } from '/@common/novastar';
import type {
  TaurusCalibrationRequest,
  TaurusFirmwareApplyRequest,
  TaurusNcpApplyRequest,
  TaurusNcpSaveRequest,
} from '/@common/taurusConfiguration';

import master, { ScreenWriteTargetError } from './MasterBrowser';
import { saveTaurusNcpDataGroupOrder } from './taurusNcp';
import classicConfigurationApi from './classicConfigurationApi';

const api = express.Router();
api.use('/configuration', classicConfigurationApi);

// const events = [
//   'add',
//   'change',
//   'illuminance',
//   'remove',
//   'screen',
//   'update',
//   'cabinet',
//   'telemetry',
//   'broadcastDetected',
// ] as const;

// const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:novastarApi`);

// api.use((req, res, next) => {
//   debug(`${req.method} ${req.url}`);
//   next();
// });
// api.use('/subscribe', (req, res) => {
//   res.writeHead(200, {
//     Connection: 'keep-alive',
//     'Content-Type': 'text/event-stream',
//     'Cache-Control': 'no-cache',
//     'access-control-allow-origin': '*',
//   });
//   res.flushHeaders();
//   const makeHandler = memoize((event: string) => (...args: unknown[]) => {
//     if (res.writable) {
//       // debug(`EVENT: ${event}: ${JSON.stringify(args)} ${req.hostname}`);
//       res.write(`event: ${event}
// data: ${JSON.stringify(args)}

// `);
//     }
//   });
//   events.forEach(event => master.on(event, makeHandler(event)));
//   const close = () => {
//     app.off('will-quit', close);
//     res.end();
//     events.forEach(event => master.off(event, makeHandler.cache.get(event)));
//     // debug(`unsubscribe: ${req.ip}`);
//   };
//   master.on('close', close);
//   req.socket.once('close', close);
//   app.once('will-quit', close);
// });

api.get('/', async (req, res) => {
  const all = await master.getAll();
  res.json(all);
});

api.post('/discover', async (_req, res) => {
  try {
    await master.discover();
    res.end();
  } catch (error) {
    res.status(500).send((error as Error).message);
  }
});

api.post('/reload', async (req, res) => {
  const { path } = req.body;
  try {
    await master.reload(path);
  } catch {
    // debug(`error: ${e}`);
  }
  res.end();
  // const device = await master.getNovastar(path);
  // if (!device) res.sendStatus(404);
  // else res.json(device);
});

api.put(['/mapping', '/taurus/mapping'], async (req, res) => {
  const { path, enabled, connectionId } = req.body ?? {};
  if (typeof path !== 'string' || !path.trim() || typeof enabled !== 'boolean') {
    res.status(400).send('Требуются путь контроллера и логическое значение enabled');
    return;
  }
  try {
    if (req.path === '/taurus/mapping') {
      if (typeof connectionId !== 'string' || !connectionId) {
        res.status(400).send('Укажите подключённый Taurus');
        return;
      }
      await master.setTaurusMapping(path, connectionId, enabled);
    } else await master.setMapping(path, enabled);
    res.sendStatus(204);
  } catch (error) {
    res
      .status(error instanceof ScreenWriteTargetError ? error.status : 502)
      .send((error as Error).message);
  }
});

api.post('/taurus/login', async (req, res) => {
  const { path, password } = req.body as { path?: string; password?: string };
  if (!path || typeof password !== 'string') {
    res.status(400).send('Taurus path and password are required');
    return;
  }
  try {
    await master.loginTaurus(path, password);
    res.end();
  } catch (error) {
    res.status(401).send((error as Error).message);
  }
});

api.put('/taurus/video-mode', async (req, res) => {
  const { path, mode } = req.body as { path?: string; mode?: TaurusDisplayMode };
  if (!path || !mode) {
    res.status(400).send('Taurus path and display mode are required');
    return;
  }
  try {
    await master.setTaurusDisplayMode(path, mode);
    res.end();
  } catch (error) {
    res.status(500).send((error as Error).message);
  }
});

api.get('/taurus/configuration', async (req, res) => {
  const path = typeof req.query.path === 'string' ? req.query.path : undefined;
  if (!path) {
    res.status(400).send('Taurus path is required');
    return;
  }
  try {
    res.json(await master.getTaurusScreenConfiguration(path));
  } catch (error) {
    res.status(500).send((error as Error).message);
  }
});

api.post('/taurus/configuration/inspect', async (req, res) => {
  const { path, filename } = req.body as { path?: string; filename?: string };
  if (!path || !filename) {
    res.status(400).send('Taurus path and SCR filename are required');
    return;
  }
  try {
    res.json(await master.inspectTaurusScreenConfiguration(path, filename));
  } catch (error) {
    res.status(400).send((error as Error).message);
  }
});

api.post('/taurus/configuration/apply', async (req, res) => {
  const { path, filename } = req.body as { path?: string; filename?: string };
  if (!path || !filename) {
    res.status(400).send('Taurus path and SCR filename are required');
    return;
  }
  try {
    res.json(await master.applyTaurusScreenConfiguration(path, filename));
  } catch (error) {
    res.status(500).send((error as Error).message);
  }
});

api.post('/taurus/configuration/restore', async (req, res) => {
  const { path } = req.body as { path?: string };
  if (!path) {
    res.status(400).send('Taurus path is required');
    return;
  }
  try {
    res.json(await master.restoreTaurusScreenConfiguration(path));
  } catch (error) {
    res.status(500).send((error as Error).message);
  }
});

api.post('/taurus/calibration/inspect', async (req, res) => {
  const { path, targets } = req.body as Partial<TaurusCalibrationRequest>;
  if (typeof path !== 'string' || !Array.isArray(targets) || !targets.length) {
    res.status(400).send('Taurus path and receiving-card targets are required');
    return;
  }
  try {
    res.json(await master.inspectTaurusCalibration(path, targets));
  } catch (error) {
    res.status(400).send((error as Error).message);
  }
});

api.post('/taurus/calibration/apply', (_req, res) => {
  res
    .status(409)
    .send('Сохранение коррекции выполняется отдельно. Обновите GMIB до 5.8.1 или новее.');
});

api.post('/taurus/ncp/inspect', async (req, res) => {
  const { path, filename } = req.body as { path?: string; filename?: string };
  if (!path || !filename) {
    res.status(400).send('Taurus path and NCP filename are required');
    return;
  }
  try {
    res.json(await master.inspectTaurusNcpConfiguration(path, filename));
  } catch (error) {
    res.status(400).send((error as Error).message);
  }
});

api.post('/taurus/ncp/apply', async (req, res) => {
  const { path, filename, cabinetIndex, targets, dataGroupOrder } =
    req.body as Partial<TaurusNcpApplyRequest>;
  if (
    !path ||
    !filename ||
    typeof cabinetIndex !== 'number' ||
    !Array.isArray(targets) ||
    !targets.length
  ) {
    res.status(400).send('Taurus path, NCP cabinet and receiving-card targets are required');
    return;
  }
  try {
    res.json(
      await master.applyTaurusNcpConfiguration(
        path,
        filename,
        cabinetIndex,
        targets,
        dataGroupOrder,
      ),
    );
  } catch (error) {
    res.status(500).send((error as Error).message);
  }
});

api.post('/taurus/ncp/save', async (req, res) => {
  const { sourcePath, destinationPath, cabinetIndex, dataGroupOrder } =
    req.body as Partial<TaurusNcpSaveRequest>;
  if (
    !sourcePath ||
    !destinationPath ||
    typeof cabinetIndex !== 'number' ||
    !Array.isArray(dataGroupOrder)
  ) {
    res.status(400).send('Source, destination, NCP cabinet and DATA group order are required');
    return;
  }
  try {
    await saveTaurusNcpDataGroupOrder(sourcePath, destinationPath, cabinetIndex, dataGroupOrder);
    res.json({ filename: destinationPath });
  } catch (error) {
    res.status(400).send((error as Error).message);
  }
});

api.post('/taurus/ncp/firmware/apply', async (req, res) => {
  const { path, filename, cabinetIndex, targets } = req.body as Partial<TaurusFirmwareApplyRequest>;
  if (
    !path ||
    !filename ||
    typeof cabinetIndex !== 'number' ||
    !Array.isArray(targets) ||
    !targets.length
  ) {
    res.status(400).send('Taurus path, NCP firmware and receiving-card targets are required');
    return;
  }
  try {
    res.json(await master.applyTaurusFirmware(path, filename, cabinetIndex, targets));
  } catch (error) {
    res.status(500).send((error as Error).message);
  }
});

const screenMethods = {
  mode: 'setDisplayMode',
  gamma: 'setGamma',
  rgbv: 'setRGBVBrightness',
} as const;

const makeHandler =
  (parameter: keyof typeof screenMethods) => async (req: Request, res: Response) => {
    const { path: address, screen = 0, value } = req.body ?? {};
    if (typeof address !== 'string' || !address.trim()) {
      res.status(400).type('text').send('Не задан адрес');
      return;
    }
    const path = address.includes(':') || address.includes('/') ? address : `${address}:5200`;
    try {
      await master[screenMethods[parameter]]({ path, screen }, value);
      res.end();
    } catch (error) {
      const status = error instanceof ScreenWriteTargetError ? error.status : 500;
      log.warn(`NovaStar write failed for ${path}`, { screen, parameter, status }, error);
      res
        .status(status)
        .type('text')
        .send(error instanceof ScreenWriteTargetError ? error.message : 'Ошибка передачи');
    }
  };

api.put('/screens/mode', makeHandler('mode'));
api.put('/screens/gamma', makeHandler('gamma'));
api.put('/screens/rgbv', makeHandler('rgbv'));
api.put('/screens/brightness', async (req, res) => {
  try {
    const { screen = -1, value, persist = false } = req.body;
    let { path } = req.body as { path: string };
    if (!path.includes(':') && !path.includes('/')) {
      path = `${path}:5200`;
    }
    await master.setBrightness({ path, screen }, value, persist === true);
    res.end();
  } catch (e) {
    res.status(e instanceof ScreenWriteTargetError ? e.status : 500).send((e as Error).message);
  }
});
api.post('/serial', (req, res) => {
  // debug(`from: ${req.ip}`);
  const { path, port } = req.body;
  const host = req.ip?.replace(/^(::ffff:)/, '');
  // debug(JSON.stringify(req.headers));
  master.createSerialConnection(path, port, host).then(
    () => res.end(),
    err => res.status(500).json({ error: (err as Error).message }),
  );
});

api.post('/telemetry/start', (req, res) => {
  const { path, selectors, progress } = req.body;
  const telemetry = master.telemetry(path);
  if (!telemetry) {
    res.sendStatus(404);
  } else {
    try {
      void telemetry
        .start({
          selectors: new Set(selectors),
          ...(progress === true && { progress: true }),
        })
        .catch(error => {
          console.error('NovaStar telemetry failed', error);
        });
      res.end();
    } catch (error) {
      if (!(error instanceof ScreenWriteTargetError)) throw error;
      res.status(error.status).json({ message: error.message });
    }
  }
});

api.post('/telemetry/cancel', (req, res) => {
  const { path } = req.body;
  const telemetry = master.telemetry(path);
  if (!telemetry) {
    res.sendStatus(404);
  } else {
    void telemetry.cancel();
    res.end();
  }
});

export default api;
