import type { DefaultListener } from 'tiny-typed-emitter';
import { TypedEmitter } from 'tiny-typed-emitter';

import Deferred from './Deferred';

export interface RunnableEvents extends DefaultListener {
  start: () => void;
  finish: () => void;
}

abstract class Runnable<
  T,
  E extends RunnableEvents = RunnableEvents,
  R = void,
> extends TypedEmitter<E> {
  protected isCanceled = false;

  private activeRun?: Deferred;

  protected get isRunning(): boolean {
    return this.activeRun !== undefined;
  }

  cancel(): Promise<void> {
    this.isCanceled = true;
    return this.activeRun?.promise ?? Promise.resolve();
  }

  async run(options: T): Promise<R> {
    const self = this as TypedEmitter<RunnableEvents>;
    // Several callers can wake up together after canceling the same run.
    while (this.isRunning) {
      await this.cancel();
    }
    this.isCanceled = false;
    const completion = new Deferred();
    this.activeRun = completion;
    try {
      self.emit('start');
      return await this.runImpl(options);
    } finally {
      // A finish listener can synchronously start another run or throw.
      this.activeRun = undefined;
      completion.resolve();
      self.emit('finish');
    }
  }

  protected abstract runImpl(options: T): Promise<R>;
}

export default Runnable;
