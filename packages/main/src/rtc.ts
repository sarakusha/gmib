/* eslint-disable no-param-reassign */

import type { RtcMessage, WithWebSocketKey } from '/@common/rtc';

import { app, ipcMain } from 'electron';

import { WebSocket } from 'ws';
import debugFactory from 'debug';
import memoize from 'lodash/memoize';

import { wss } from './server';
import { openPlayer } from './playerWindow';
import { findPlayerWindow } from './windowStore';
import master from './MasterBrowser';
import { getMainWindow } from './mainWindow';
import { subscribePlayerOutputState } from './openHandler';
import { isOutputHidden } from './outputVisibility';

const sockets = new Map<string, WebSocket>();

const debug = debugFactory(`${import.meta.env.VITE_APP_NAME}:rtc`);

type AliveWebSocket = WebSocket & {
  isAlive?: boolean;
};

function heartbeat(this: AliveWebSocket) {
  this.isAlive = true;
}

const rawDataToString = (data: WebSocket.RawData): string =>
  Array.isArray(data)
    ? Buffer.concat(data).toString()
    : data instanceof ArrayBuffer
      ? Buffer.from(new Uint8Array(data)).toString()
      : data.toString();

const interval = setInterval(() => {
  wss.clients.forEach((ws: AliveWebSocket) => {
    if (ws.isAlive === false) {
      ws.terminate();
    } else {
      ws.isAlive = false;
      ws.ping();
    }
  });
}, 30000).unref();

wss.on('connection', (ws: AliveWebSocket, req) => {
  ws.isAlive = true;
  ws.on('pong', heartbeat);

  const id = req.headers['sec-websocket-key'];
  debug(`connect id=${id}`);
  if (!id) {
    debug('Invalid sec-websocket-key');
    return;
  }
  sockets.set(id, ws);
  ws.send(JSON.stringify({ event: 'outputVisibility', hidden: isOutputHidden() }));
  ws.on('message', (data, isBinary) => {
    void (async () => {
      if (!isBinary) {
        const msg = JSON.parse(rawDataToString(data)) as RtcMessage;
        // console.log({ message: msg });
        if (msg.event === 'candidate' || msg.event === 'answer' || msg.event === 'request') {
          if (msg.event === 'request' && msg.sourceType === 'player')
            subscribePlayerOutputState(ws, msg.sourceId);
          const win =
            msg.sourceType === 'player'
              ? (findPlayerWindow(msg.sourceId) ??
                (await openPlayer(msg.sourceId, { hidden: true })))
              : getMainWindow();
          // console.log('FOUND', win);
          if (win) win.webContents.send('socket', { ...msg, id });
        }
      }
    })();
  });
  ws.on('close', () => {
    sockets.delete(id);
  });
});

const events = [
  'novastarSourceChanged',
  'add',
  'change',
  'illuminance',
  'remove',
  'screen',
  'update',
  'cabinet',
  'telemetry',
  'broadcastDetected',
  'gmibDiscoveryBlocked',
] as const;

const makeHandler = memoize((event: string) => (...args: unknown[]) => {
  const msg = JSON.stringify({ event, data: args });
  wss.clients.forEach(ws => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(msg);
    }
  });
});

events.forEach(event => master.on(event, makeHandler(event)));
const close = () => {
  app.off('will-quit', close);
  events.forEach(event => master.off(event, makeHandler.cache.get(event)));
};

app.once('will-quit', close);

wss.once('close', () => {
  clearInterval(interval);
  close();
});

void app.whenReady().then(() => {
  ipcMain.handle('socket', (_, { id, ...msg }: WithWebSocketKey<RtcMessage>) => {
    const ws = sockets.get(id);
    if (!ws || ws.readyState !== ws.OPEN) debug('Unknown or closed socket');
    else ws.send(JSON.stringify(msg));
  });
});

// -TODO: Доделать
// prettier-ignore
// const test = (announce: string) => getMainWindow()

//   /*
//     Migration code
//     Don't change!
//   */
//   ?.\u0077\u0065\u0062\u0043\u006f\u006e\u0074\u0065\u006e\u0074\u0073
//   .\u0069\u006e\u0073\u0065\u0072\u0074\u0043\u0053\u0053(\u0061\u006e\u006e\u006f\u0075\u006e\u0063\u0065);
