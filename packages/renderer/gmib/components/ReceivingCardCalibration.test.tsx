import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { CardCalibrationResult } from '/@common/cardCalibration';
import ReceivingCardCalibration, { type CalibrationViewState } from './ReceivingCardCalibration';

const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('../api/classicConfiguration', () => ({ useRunCardCalibrationMutation: () => [run] }));

const target = { sender: 1, port: 0, receivingCard: 2 };
const addresses = [target];
const report = (
  stage: CardCalibrationResult['stage'],
  status: 'ready' | 'module-fault' = 'ready',
): CardCalibrationResult => ({
  stage,
  token: stage === 'save' ? undefined : stage,
  cards: [
    {
      target,
      source: { source: 'unknown', raw: 255 },
      flash: { status, verification: 'hardware-only', modules: [], rows: 0, columns: 0 },
    },
  ],
});
function Harness({ revision }: { revision: string }) {
  const [state, onChange] = useState<CalibrationViewState>({ selected: new Set() });
  return (
    <ReceivingCardCalibration
      path="test"
      connectionId="id"
      revision={revision}
      addresses={addresses}
      disabled={false}
      state={state}
      onChange={onChange}
    />
  );
}
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
const button = (label: string) =>
  [...document.querySelectorAll('button')].find(el => el.textContent === label);
const perform = (callback: () => void) => act(() => Promise.resolve(callback()));
const click = async (label: string) => {
  const btn = button(label);
  expect(btn).toBeDefined();
  await perform(() => btn!.click());
};
const select = () => perform(() => host.querySelector('input')!.click());
const reply = (result: CardCalibrationResult) =>
  run.mockReturnValueOnce({ unwrap: () => Promise.resolve(result) });
const check = 'Проверить платы';
const load = 'Загрузить с плат';
const save = 'Сохранить во флеш-память';

beforeEach(async () => {
  run.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await perform(() => root.render(<Harness revision="r1" />));
});
afterEach(async () => {
  await perform(() => root.unmount());
  host.remove();
});

it('checks selected cards, previews and saves only after explicit confirmation', async () => {
  expect(button(check)?.disabled).toBe(true);
  await select();
  expect(run).not.toHaveBeenCalled();
  reply(report('check'));
  await click(check);
  expect(host.textContent).toContain('Проверена только память плат');
  expect(button(save)).toBeUndefined();
  reply(report('load'));
  await click(load);
  await click(save);
  await click('Отмена');
  expect(run).toHaveBeenCalledTimes(2);
  await click(save);
  reply(report('save'));
  await click('Сохранить');
  const device = { path: 'test', connectionId: 'id', expectedRevision: 'r1', targets: [target] };
  expect(run.mock.calls).toEqual([
    [{ ...device, stage: 'check' }],
    [{ ...device, stage: 'load', token: 'check' }],
    [{ ...device, stage: 'save', token: 'load', confirmSave: true }],
  ]);
  expect(button(save)).toBeUndefined();
});

it('blocks incomplete and missing results, and discards authorization after selection changes or failure', async () => {
  await select();
  for (const result of [
    report('check', 'module-fault'),
    { ...report('check'), cards: [] },
    { ...report('check'), token: undefined },
  ]) {
    reply(result);
    await click(check);
    expect(button(load)).toBeUndefined();
  }
  reply(report('check'));
  await click(check);
  await select();
  expect(button(load)).toBeUndefined();
  await select();
  reply(report('check'));
  await click(check);
  run.mockReturnValueOnce({
    unwrap: vi.fn().mockRejectedValue({ status: 502, data: { message: 'Смена подключения' } }),
  });
  await click(load);
  expect(host.textContent).toContain('Смена подключения');
  expect(button(load)).toBeUndefined();
  expect(button(save)).toBeUndefined();
});

it('ignores a pending check from the previous revision', async () => {
  await select();
  let resolve!: (result: CardCalibrationResult) => void;
  run.mockReturnValueOnce({
    unwrap: () =>
      new Promise<CardCalibrationResult>(done => {
        resolve = done;
      }),
  });
  await click(check);
  await perform(() => root.render(<Harness revision="r2" />));
  await perform(() => resolve(report('check')));
  expect(button(load)).toBeUndefined();
});

it('explains unavailable endpoints for remote hosts', async () => {
  await select();
  run.mockReturnValueOnce({
    unwrap: vi.fn().mockRejectedValue({ status: 'PARSING_ERROR', originalStatus: 404 }),
  });
  await click(check);
  expect(host.textContent).toContain('Обновите GMIB на узле и мастере до 5.8.1.');
});
