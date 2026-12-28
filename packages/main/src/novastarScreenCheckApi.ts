import express from 'express';

import type { ScanFrame } from '/@common/novastarScreenCheck';
import { readClassicTopology } from './classicTopology';
import type { AuthorizationContext } from './auth';
import master, { ScreenWriteTargetError } from './MasterBrowser';
import {
  previewScreen,
  scanScreen,
  StaleScreenCheck,
  supportsScreenCheck,
  testCabinet,
} from './novastarScreenCheck';

const api = express.Router();
const running = new Map<
  string,
  { connectionId: string; operationId: string; abort: AbortController }
>();

// Mounted before LAN proxying. Never forward a test or a cancellation to another GMIB.
api.post('/:action', async (req, res) => {
  const authorization: AuthorizationContext | undefined = res.locals.authorization;
  if (authorization?.kind !== 'local') {
    res.sendStatus(403);
    return;
  }
  const { action } = req.params;
  const { path, connectionId, operationId } = req.body ?? {};
  if (
    typeof path !== 'string' ||
    !path ||
    typeof connectionId !== 'string' ||
    !connectionId ||
    (action !== 'scan' && (typeof operationId !== 'string' || !operationId))
  ) {
    res.status(400).json({ message: 'Не указано подключение или номер проверки.' });
    return;
  }
  if (action === 'stop') {
    const active = running.get(path);
    if (!active || active.connectionId !== connectionId || active.operationId !== operationId) {
      res.status(409).json({ message: 'Этот тест уже не выполняется.' });
      return;
    }
    active.abort.abort();
    res.sendStatus(204);
    return;
  }
  if (action !== 'scan' && action !== 'test') {
    res.sendStatus(404);
    return;
  }

  // One response per local scan. A partial stream never grants a scanId for tests.
  const stream = action === 'scan' && req.headers?.accept === 'application/x-ndjson';
  const writeFrame = (frame: ScanFrame) => {
    if (!res.headersSent) res.type('application/x-ndjson');
    res.write(JSON.stringify(frame) + '\n');
  };
  const abort = new AbortController();
  const onClose = () => abort.abort();
  res.once('close', onClose);
  try {
    const result = await master.withClassicConfiguration(
      path,
      connectionId,
      async (controller, assertCurrent) => {
        if (!supportsScreenCheck(controller, path))
          throw new ScreenWriteTargetError(404, 'Проверка экрана недоступна на этом подключении.');
        if (action === 'scan') {
          const previewLayout = stream ? previewScreen(controller, writeFrame) : undefined;
          // Share the revision used by the existing confirmed Ethernet reset.
          const { revision } = await readClassicTopology(controller);
          assertCurrent();
          const { selectors } = req.body;
          return scanScreen(
            controller,
            () => {
              assertCurrent();
              abort.signal.throwIfAborted();
            },
            revision,
            Array.isArray(selectors) ? selectors : [],
            stream ? writeFrame : undefined,
            previewLayout,
          );
        }
        running.set(path, { connectionId, operationId, abort });
        return testCabinet(controller, req.body, assertCurrent, abort.signal);
      },
    );
    if (res.destroyed) return;
    if (stream && 'scanId' in result) {
      writeFrame({ report: result });
      res.end();
    } else res.json(result);
  } catch (error) {
    if (res.destroyed) return;
    const status =
      error instanceof ScreenWriteTargetError
        ? error.status
        : error instanceof StaleScreenCheck
          ? 409
          : error instanceof RangeError
            ? 400
            : 502;
    const message = error instanceof Error ? error.message : String(error);
    if (res.headersSent) {
      writeFrame({ message });
      res.end();
    } else res.status(status).json({ message });
  } finally {
    res.off('close', onClose);
    if (running.get(path)?.abort === abort) running.delete(path);
  }
});

export default api;
