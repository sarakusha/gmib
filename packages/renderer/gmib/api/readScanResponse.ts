import type { ScanFrame, ScanUpdate } from '/@common/novastarScreenCheck';

/** HTTP chunk boundaries can fall inside a UTF-8 character, or span multiple cards. */
export async function readScanResponse(response: Response, progress: (update: ScanUpdate) => void) {
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('application/x-ndjson'))
    return type.includes('application/json')
      ? (response.json() as Promise<unknown>)
      : response.text();

  const reader = response.body?.getReader();
  if (!reader) throw new Error('Пустой ответ диагностики');
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error('Проверка экрана прервана');
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        const update: ScanFrame = JSON.parse(line);
        if ('report' in update) return update.report;
        if ('message' in update) return update;
        progress(update);
      }
    }
  } finally {
    reader.releaseLock();
  }
}
