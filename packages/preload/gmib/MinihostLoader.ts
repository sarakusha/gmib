import type { IDevice, NibusError } from '@nibus/core';

import type { RunnableEvents } from '/@common/Runnable';
import Runnable from '/@common/Runnable';
import type { IModuleInfo, LoaderOptions } from '/@common/helpers';
import { getMinihostGrid, toErrorMessage } from '/@common/helpers';
import log from '../common/initlog';

class MinihostSelectionError extends Error {}

interface MinihostPollOptions<T> extends LoaderOptions {
  onColumn?: (column: IModuleInfo<T>[]) => void;
}

// Не срабатывает instanceof!!!
const isNibusError = (error: unknown): error is NibusError => {
  if (typeof error !== 'object' || error === null) return false;
  const proto = Object.getPrototypeOf(error);
  if (!proto || typeof proto !== 'object') return false;
  const ctor = (proto as { constructor?: unknown }).constructor;
  return typeof ctor === 'function' && ctor.name === 'NibusError';
};

abstract class MinihostLoader<T extends { t?: number }> extends Runnable<
  MinihostPollOptions<T>,
  RunnableEvents,
  IModuleInfo<T>[]
> {
  protected xMin?: number;

  protected xMax?: number;

  protected yMin?: number;

  protected yMax?: number;

  protected selectors?: Set<number>;

  protected constructor(readonly device: IDevice) {
    super();
  }

  abstract getInfo(x: number, y: number): Promise<T>;

  abstract isInvertH(): boolean;

  abstract isInvertV(): boolean;

  protected async writeSelection(x: number, y: number, ids: number[], selector?: number) {
    // On Minihost 2.06b the coordinates may be unchanged. An empty write would write all properties.
    if (!ids.length) return;
    const { device } = this;
    let written: number[] = [];
    let writeError: unknown;
    try {
      written = await device.write(...ids);
    } catch (error) {
      writeError = error;
    }

    // NiBUS also reports individual write failures as negative IDs in a resolved promise.
    const failed = ids.filter(id => !written.includes(id) || written.includes(-id));
    if (!failed.length) return;
    const details = failed.map(id => {
      const reason = writeError ?? device.getError(id) ?? 'нет подтверждения';
      return `${device.getName(id)} (${id}): ${toErrorMessage(reason)}`;
    });
    const parameter = selector === undefined ? '' : `, selector=${selector}`;
    log.warn(`Minihost ${device.address} (${x}, ${y})${parameter}: ${details.join(', ')}`);
    const selectorFailed = failed.length === 1 && device.getName(failed[0]) === 'selector';
    throw new MinihostSelectionError(
      selectorFailed ? 'Не удалось выбрать параметр' : 'Не удалось выбрать модуль',
    );
  }

  private async readColumn(x: number): Promise<IModuleInfo<T>[]> {
    const { yMin = 0, yMax = 0 } = this;
    const columnInfo: IModuleInfo<T>[] = [];
    for (let y = yMin; y <= yMax && !this.isCanceled; y += 1) {
      try {
        const info = await this.getInfo(x, y);
        columnInfo.push({ x, y, info });
      } catch (error) {
        if (error instanceof MinihostSelectionError) {
          columnInfo.push({ x, y, error: error.message });
          continue;
        }
        if (!isNibusError(error)) throw error;
        for (let row = y; row <= yMax; row += 1) {
          columnInfo.push({ x, y: row, error: error.message });
        }
        break;
      }
    }
    return columnInfo;
  }

  async runImpl(options: MinihostPollOptions<T>): Promise<IModuleInfo<T>[]> {
    const { columns, rows } = getMinihostGrid(this.device);
    const {
      xMin = 0,
      xMax = columns - 1,
      yMin = 0,
      yMax = rows - 1,
      selectors,
      onColumn,
    } = options;
    this.xMin = xMin;
    this.xMax = xMax;
    this.yMin = yMin;
    this.yMax = yMax;
    this.selectors = new Set(selectors);
    const modules: IModuleInfo<T>[] = [];
    let x: number;
    let step: number;
    let check: (val: number) => boolean;
    if (this.isInvertH()) {
      x = xMax;
      step = -1;
      check = i => i >= xMin;
    } else {
      x = xMin;
      step = 1;
      check = i => i <= xMax;
    }
    while (!this.isCanceled && check(x)) {
      let column = await this.readColumn(x);
      if (this.isCanceled) break;
      if (this.isInvertV()) {
        column = column.reverse();
      }
      onColumn?.(column);
      modules.push(...column);
      x += step;
    }
    // Published columns stay in history, but a partial poll cannot confirm cooling.
    return this.isCanceled ? [] : modules;
  }
}

export default MinihostLoader;
