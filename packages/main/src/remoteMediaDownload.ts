import type { FileHandle } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

import type { MediaDownloadProgress } from '/@common/mediaDownload';

const idleMs = 120_000;
const maxRetries = 4;
class Interrupted extends Error {}

type RemoteFile = {
  total?: number;
  etag: string | null;
  modified: string | null;
};

const getLength = (response: Response) => {
  const size = response.headers.get('content-length');
  if (size === null) return undefined;
  if (!/^\d+$/.test(size) || !Number.isSafeInteger(Number(size)))
    throw new Error('Сервер вернул некорректный размер файла');
  return Number(size);
};

// Express static files normally have weak ETags. Only a strong ETag or an HTTP
// date can be sent in If-Range. Also compare the original ETag before appending.
const validator = (file: RemoteFile) => {
  if (file.etag?.startsWith('"')) return file.etag;
  return file.modified && Number.isFinite(Date.parse(file.modified)) ? file.modified : undefined;
};

const checkResponse = (response: Response, offset: number, previous?: RemoteFile): RemoteFile => {
  const { status, headers } = response;
  if (status === 404) throw new Error('Файл на удаленном компьютере не найден');
  if (status === 408 || status === 429 || status >= 500) throw new Interrupted('HTTP ' + status);
  if ((status !== 200 && status !== 206) || !response.body)
    throw new Error('Ошибка загрузки файла: HTTP ' + status);
  const etag = headers.get('etag');
  const modified = headers.get('last-modified');
  const encoding = headers.get('content-encoding');
  const encoded = encoding && encoding !== 'identity';
  const size = encoded ? undefined : getLength(response);
  if (status === 200) return { total: size, etag, modified };

  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers.get('content-range') ?? '');
  const total = previous?.total;
  if (
    !offset ||
    !previous ||
    total === undefined ||
    !range ||
    encoded ||
    Number(range[1]) !== offset ||
    Number(range[2]) !== total - 1 ||
    Number(range[3]) !== total ||
    (size !== undefined && size !== total - offset)
  )
    throw new Error('Сервер вернул неверный диапазон файла при докачке');
  if (etag !== previous.etag || modified !== previous.modified)
    throw new Error('Файл изменился на удалённом компьютере. Скачайте его заново');
  return previous;
};

export const copyRemoteMedia = async (
  session: Electron.Session,
  url: string,
  output: FileHandle,
  signal: AbortSignal,
  report: (progress: MediaDownloadProgress) => void,
): Promise<void> => {
  let received = 0;
  let file: RemoteFile | undefined;

  const transfer = async () => {
    const timeout = new AbortController();
    const attempt = AbortSignal.any([signal, timeout.signal]);
    let timer: NodeJS.Timeout;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => timeout.abort(), idleMs);
      timer.unref();
    };
    const interrupted = (error: unknown): never => {
      signal.throwIfAborted();
      throw new Interrupted(
        timeout.signal.aborted
          ? 'Нет данных от удалённого компьютера в течение 2 минут'
          : 'Соединение прервано',
        { cause: error },
      );
    };
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const cancel = () => {
      void reader?.cancel().catch(() => undefined);
    };
    reset();
    try {
      const headers: Record<string, string> = {};
      if (received && file) {
        headers.Range = 'bytes=' + received + '-';
        const tag = validator(file);
        if (tag) headers['If-Range'] = tag;
      }
      const response = await session
        .fetch(url, {
          headers,
          redirect: 'manual',
          signal: attempt,
          cache: 'no-store',
        })
        .catch(interrupted);
      reader = response.body?.getReader();
      attempt.addEventListener('abort', cancel, { once: true });
      if (attempt.aborted) interrupted(attempt.reason);
      file = checkResponse(response, received, file);
      if (response.status === 200 && received) {
        // If-Range failed or Range is unsupported. Never append a full response.
        await output.truncate(0);
        received = 0;
      }
      const { total } = file;
      report({ received, total });
      reset();
      for (;;) {
        const { done, value } = await reader!.read().catch(interrupted);
        if (attempt.aborted) interrupted(attempt.reason);
        if (done) break;
        if (!value.byteLength) continue;
        reset();
        if (total !== undefined && received + value.byteLength > total)
          throw new Error('Получено больше данных, чем указано в размере файла');
        // Explicit positions also handle restarting from zero after truncate().
        let written = 0;
        while (written < value.byteLength) {
          const { bytesWritten } = await output.write(
            value,
            written,
            value.byteLength - written,
            received,
          );
          if (!bytesWritten) throw new Error('Не удалось записать медиафайл');
          written += bytesWritten;
          received += bytesWritten;
        }
        report({ received, total });
      }
      if (total !== undefined && received !== total)
        throw new Interrupted('Получена только часть файла');
    } finally {
      clearTimeout(timer!);
      attempt.removeEventListener('abort', cancel);
      cancel();
    }
  };

  for (let retry = 0; ; retry++) {
    signal.throwIfAborted();
    try {
      await transfer();
      return;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof Interrupted)) throw error;
      if (
        retry >= maxRetries ||
        (received &&
          (!file || !validator(file) || file.total === undefined || received >= file.total))
      ) {
        throw new Error(error.message + '. Проверьте соединение и повторите скачивание', {
          cause: error,
        });
      }
      report({ received, total: file?.total, retry: retry + 1 });
      await sleep(1000 * 2 ** retry, undefined, { signal });
    }
  }
};
