import express from 'express';

import { readClassicTopology } from './classicTopology';
import type { AuthorizationContext } from './auth';
import master, { ScreenWriteTargetError } from './MasterBrowser';
import {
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
          );
        }
        running.set(path, { connectionId, operationId, abort });
        return testCabinet(controller, req.body, assertCurrent, abort.signal);
      },
    );
    if (!res.destroyed) res.json(result);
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
    res.status(status).json({ message: error instanceof Error ? error.message : String(error) });
  } finally {
    res.off('close', onClose);
    if (running.get(path)?.abort === abort) running.delete(path);
  }
});

export default api;
