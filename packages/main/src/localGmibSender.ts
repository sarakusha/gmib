import { app } from 'electron';
import { isGmib } from '/@common/WindowParams';
import { findParamsByWebContentsId } from './windowStore';
import { port as localHttpPort } from './config';
import { getGmibWindowUrl } from './mainWindowUrl';

export const requireLocalGmibSender = (event: Electron.IpcMainInvokeEvent): void => {
  const params = findParamsByWebContentsId(event.sender.id);
  if (
    !isGmib(params) ||
    params.host !== 'localhost' ||
    !event.senderFrame ||
    event.senderFrame !== event.sender.mainFrame
  ) {
    throw new Error('Команда доступна только в локальном окне GMIB');
  }
  const expected = new URL(
    getGmibWindowUrl(
      localHttpPort,
      params.nibusPort,
      params.host,
      import.meta.env.DEV && !app.isPackaged ? import.meta.env.VITE_DEV_SERVER_URL : undefined,
    ),
  );
  const actual = new URL(event.senderFrame.url);
  if (event.senderFrame.origin !== expected.origin || actual.pathname !== expected.pathname) {
    throw new Error('Запрос из недоверенной страницы');
  }
};
