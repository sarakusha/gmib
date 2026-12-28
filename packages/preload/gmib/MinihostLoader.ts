import type { IDevice, NibusError } from '@nibus/core';

import type { RunnableEvents } from '/@common/Runnable';
import Runnable from '/@common/Runnable';
import type { IModuleInfo, LoaderOptions } from '/@common/helpers';
import { getMinihostGrid, toErrorMessage } from '/@common/helpers';
import log from '../common/initlog';

class MinihostModuleError extends Error {}

interface MinihostPollOptions<T> extends LoaderOptions {
  onModule?: (module: IModuleInfo<T>) => void;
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
  static readonly DOMAIN = 'MODUL';

  protected abstract readonly moduleResponseSize: number;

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

  private warnModule(x: number, y: number, selector: number | undefined, details: string) {
    const parameter = selector === undefined ? '' : `, selector=${selector}`;
    log.warn(`Minihost ${this.device.address} (${x}, ${y})${parameter}: ${details}`);
  }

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
    this.warnModule(x, y, selector, details.join(', '));
    const selectorFailed = failed.length === 1 && device.getName(failed[0]) === 'selector';
    throw new MinihostModuleError(
      selectorFailed ? 'Не удалось выбрать параметр' : 'Не удалось выбрать модуль',
    );
  }

  protected async readModule(x: number, y: number, selector?: number): Promise<Buffer> {
    const { moduleResponseSize: size } = this;
    // NiBUS can finish an upload on an empty segment and return only the preceding bytes.
    const data = await this.device.upload(MinihostLoader.DOMAIN, 0, size);
    if (data.length !== size) {
      this.warnModule(
        x,
        y,
        selector,
        `${MinihostLoader.DOMAIN} (байт): получено ${data.length}, ожидалось ${size}`,
      );
      throw new MinihostModuleError(
        data.length < size ? 'Неполный ответ модуля' : 'Неверная длина ответа модуля',
      );
    }
    return data;
  }

  private async readColumn(
    x: number,
    onModule: MinihostPollOptions<T>['onModule'],
  ): Promise<IModuleInfo<T>[]> {
    const { yMin = 0, yMax = 0 } = this;
    const columnInfo: IModuleInfo<T>[] = [];
    const publish = (module: IModuleInfo<T>) => {
      if (this.isCanceled) return;
      columnInfo.push(module);
      onModule?.(module);
    };
    for (let y = yMin; y <= yMax && !this.isCanceled; y += 1) {
      let info: T;
      try {
        info = await this.getInfo(x, y);
      } catch (error) {
        if (error instanceof MinihostModuleError) {
          publish({ x, y, error: error.message });
          continue;
        }
        if (!isNibusError(error)) throw error;
        for (let row = y; row <= yMax; row += 1) {
          publish({ x, y: row, error: error.message });
        }
        break;
      }
      publish({ x, y, info });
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
      onModule,
      onColumn,
    } = options;
    this.xMin = xMin;
    this.xMax = xMax;
    this.yMin = yMin;
    this.yMax = yMax;
    this.selectors = selectors === undefined ? undefined : new Set(selectors);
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
      let column = await this.readColumn(x, onModule);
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
