// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { readScanResponse } from './readScanResponse';

const headers = { 'content-type': 'application/x-ndjson; charset=utf-8' };
it('delivers complete updates before the report even across UTF-8 and HTTP chunk boundaries', async () => {
  const stream = new TransformStream<Uint8Array>();
  const writer = stream.writable.getWriter();
  const update = vi.fn();
  const reading = readScanResponse(new Response(stream.readable, { headers }), update);
  const bytes = new TextEncoder().encode('{"layout":[]}\n{"current":"карта"}\n');
  await writer.write(bytes.subarray(0, bytes.indexOf(0xd0) + 1));
  expect(update.mock.calls).toEqual([[{ layout: [] }]]);
  await writer.write(bytes.subarray(bytes.indexOf(0xd0) + 1));
  expect(update.mock.calls[1]).toEqual([{ current: 'карта' }]);
  await writer.write(new TextEncoder().encode('{"report":{"scanId":"done"}}\n'));
  await writer.close();
  expect(await reading).toEqual({ scanId: 'done' });
});

it('rejects a truncated stream and handles explicit errors and JSON hosts', async () => {
  const update = vi.fn();
  await expect(
    readScanResponse(new Response('{"layout":[]}\n', { headers }), update),
  ).rejects.toThrow('прервана');
  expect(
    await readScanResponse(new Response('{"message":"ошибка"}\n', { headers }), update),
  ).toEqual({ message: 'ошибка' });
  expect(await readScanResponse(Response.json({ scanId: 'old' }), update)).toEqual({
    scanId: 'old',
  });
});
