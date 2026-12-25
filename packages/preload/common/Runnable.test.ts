import { expect, it, vi } from 'vitest';

import Runnable from '/@common/Runnable';

class Task extends Runnable<() => Promise<void>> {
  get running() {
    return this.isRunning;
  }

  get canceled() {
    return this.isCanceled;
  }

  protected runImpl(work: () => Promise<void>) {
    return work();
  }
}

const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));

it('waits for each canceled run before starting the next waiter', async () => {
  const task = new Task();
  const events: string[] = [];
  task.on('start', () => events.push('start'));
  task.on('finish', () => events.push('finish'));
  const gates = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
  const runs = gates.map(gate => task.run(() => gate.promise));
  expect(task.canceled).toBe(true);
  expect(events).toEqual(['start']);

  gates[0].resolve();
  await runs[0];
  expect(events).toEqual(['start', 'finish', 'start']);
  expect(task.canceled).toBe(true);
  gates[1].resolve();
  await runs[1];
  expect(task.running).toBe(true);
  expect(task.canceled).toBe(false);

  const stopped = vi.fn();
  const cancel = task.cancel().then(stopped);
  await nextTurn();
  expect(stopped).not.toHaveBeenCalled();
  gates[2].resolve();
  await Promise.all([...runs, cancel]);
  expect(stopped).toHaveBeenCalledOnce();
  expect(task.running).toBe(false);
  expect(events).toEqual(['start', 'finish', 'start', 'finish', 'start', 'finish']);
});

it('keeps cancellation tied to its own run when finish starts another one', async () => {
  const task = new Task();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const firstDone = vi.fn();
  const secondDone = vi.fn();
  const run = task.run(() => first.promise);
  void task.cancel().then(firstDone);
  let restarted: Promise<void> | undefined;
  task.once('finish', () => {
    restarted = task.run(() => second.promise);
    void task.cancel().then(secondDone);
  });
  first.resolve();
  await run;
  await nextTurn();
  expect(firstDone).toHaveBeenCalledOnce();
  expect(secondDone).not.toHaveBeenCalled();
  expect(task.running).toBe(true);
  second.resolve();
  await restarted;
  expect(secondDone).toHaveBeenCalledOnce();
});

it.each(['start', 'finish'] as const)('releases waiters when a %s listener throws', async event => {
  const task = new Task();
  const stopped = vi.fn();
  task.once('start', () => {
    void task.cancel().then(stopped);
  });
  task.once(event, () => {
    throw new Error(event);
  });
  await expect(task.run(() => Promise.resolve())).rejects.toThrow(event);
  await nextTurn();
  expect(stopped).toHaveBeenCalledOnce();
  expect(task.running).toBe(false);
  await task.run(() => Promise.resolve());
  expect(task.canceled).toBe(false);
});

it('releases a waiting run after a failure without blocking other instances', async () => {
  const task = new Task();
  const gate = Promise.withResolvers<void>();
  const first = task.run(() => gate.promise);
  const next = vi.fn(async () => {});
  const second = task.run(next);
  await new Task().run(async () => {});
  expect(next).not.toHaveBeenCalled();
  gate.reject(new Error('read failed'));
  await expect(first).rejects.toThrow('read failed');
  await second;
  expect(next).toHaveBeenCalledOnce();
});
