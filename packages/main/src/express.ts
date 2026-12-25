import path from 'path';

// import debugFactory from 'debug';
import { app as electronApp } from 'electron';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import log from 'electron-log';
import cors from 'cors';
import bodyParser from 'body-parser';

import api, { mediaRoot } from './api';
import { dbReady } from './db';
import { SchedulerValidationError } from './schedulerStore';
import { playerConfigurationJson } from './playerConfigurationApi';
import { MAX_CLASSIC_BASE64_LENGTH } from '/@common/classicConfiguration';
import { app } from './server';
import { localPluginApiHandler, pluginStaticHandler } from './pluginHost';

import preventLoadSourceMap from '/@common/preventLoadSourceMap.mjs';

// const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:express`);
const isDevRuntime = import.meta.env.DEV && !electronApp.isPackaged;

// const isAuthorized = (req: IncomingMessage) =>
//   import.meta.env.DEV ||
//   (req.url && url.parse(req.url, true).query.access_token === secret) ||
//   req.headers.authorization === `Bearer ${secret}`;

// const isAuthorizedHandler: RequestHandler = (req, res, next) => {
//   if (isAuthorized(req)) {
//     next();
//   } else {
//     res.sendStatus(401);
//   }
// };

app.use(
  helmet({
    contentSecurityPolicy: false,
    hsts: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }),
);
app.use(cors({ origin: '*', exposedHeaders: ['x-ni-identifier', 'x-from', 'x-novastar-status'] }));
!isDevRuntime && app.use(preventLoadSourceMap);

app.use((_, res, next) => {
  const locals = res.locals as { receivedAt?: number };
  locals.receivedAt = Date.now();
  next();
});

// Plugin backups and small embedded logos use a larger local-only JSON limit.
app.use('/plugins/:pluginId/api', (req, res, next) => {
  const address = req.socket.remoteAddress?.replace(/^::ffff:/, '');
  const origin = req.headers.origin;
  if (
    !['127.0.0.1', '::1'].includes(address ?? '') ||
    (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`)
  ) {
    res.sendStatus(403);
    return;
  }
  bodyParser.json({ limit: '20mb' })(req, res, next);
});
// Parse the signed JSON body before API authentication, with a bounded limit
// for configuration files. Other API requests retain their usual JSON limit.
app.use('/api/player-configuration', playerConfigurationJson);
app.use(
  '/api/novastar/configuration',
  bodyParser.json({ limit: MAX_CLASSIC_BASE64_LENGTH + 1024 * 1024 }),
);
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: false }));

app.use('/plugins/:pluginId/api', localPluginApiHandler);
app.use('/plugins/:pluginId', pluginStaticHandler);

if (!isDevRuntime) {
  const root = path.join(__dirname, '../../renderer/dist');
  app.get('/index.html' /* , isAuthorizedHandler */);
  app.get('/player.html' /* , isAuthorizedHandler */);
  app.use(express.static(root));
}

const outputRoot = path.resolve(__dirname, '../assets/output');

app.use(
  '/output',
  // (req, res, next) => {
  //   debug(
  //     `${req.method} ${req.url} ${outputRoot} ${fs.existsSync(
  //       path.join(outputRoot, 'index.html'),
  //     )}`,
  //   );
  //   next();
  // },
  express.static(outputRoot),
);

const errorHandler = (error: Error, req: Request, res: Response, next: NextFunction) => {
  if (error instanceof SchedulerValidationError) {
    log.warn(`[scheduler] ${req.method} ${req.path}`, error);
    res.status(400).json({ message: error.message });
  } else if ('errno' in error && 'code' in error && error.code === 'SQLITE_CONSTRAINT') {
    const { message, code, errno } = error;
    res.status(409).json({ message, code, errno });
  } else {
    next(error); // forward to next middleware
  }
};

app.use('/public', express.static(mediaRoot));
app.use(
  '/api',
  (_, __, next) => {
    void dbReady.then(next);
  },
  api,
);
app.use(errorHandler);
