import type { IDevice } from '@nibus/core';
import debounce from 'lodash/debounce';

import Deferred from '/@common/Deferred';
import { toErrorMessage, type ValueType } from '/@common/helpers';

import log from '../common/initlog';

type Write = { name: string; value: ValueType; done: Deferred };

export function createDeviceWriter(
  device: IDevice,
  isCurrent: () => boolean,
  preview: (name: string) => void,
  publish: (ids: number[], failed: number[]) => void,
) {
  const { connection } = device;
  const proto = Reflect.getPrototypeOf(device) ?? {};
  const writable = new Set(
    ((Reflect.getMetadata('mibProperties', proto) ?? []) as string[]).filter(name =>
      Reflect.getMetadata('isWritable', proto, name),
    ),
  );
  const pending = new Map<number, Write>();
  const active = new Map<number, Write>();
  const checkDevice = () => {
    if (!connection || connection.isClosed || device.connection !== connection || !isCurrent()) {
      throw new Error('Устройство отключено');
    }
  };
  const failedWrite = () => new Error('Не удалось записать свойство');

  const flush = async (brightnessOnly: boolean) => {
    for (const [id, write] of pending) {
      if ((write.name === 'brightness') !== brightnessOnly) continue;
      active.set(id, write);
      pending.delete(id);
    }
    if (!active.size) return;
    const ids = [...active.keys()];
    try {
      checkDevice();
      // A readback from the preceding batch can have replaced the queued value.
      for (const { name, value } of active.values()) Object.assign(device, { [name]: value });
      // Do not drain unrelated dirty registers, e.g. a failed module selection.
      const written = await device.write(...ids).catch(error => {
        log.warn(
          `NiBUS ${device.address}: запись свойств ${ids.join(', ')}`,
          toErrorMessage(error),
        );
        return [] as number[];
      });
      checkDevice();
      const failed = ids.filter(id => !written.includes(id) || written.includes(-id));
      for (const id of failed) {
        log.warn(
          `NiBUS ${device.address}: запись ${device.getName(id)}`,
          device.getError(id) ?? written,
        );
      }
      const readable = failed.filter(id =>
        Reflect.getMetadata('isReadable', proto, device.getName(id)),
      );
      if (readable.length) {
        try {
          await device.read(...readable);
        } catch (error) {
          log.warn(`NiBUS ${device.address}: контрольное чтение`, toErrorMessage(error));
        }
        checkDevice();
      }
      publish(
        ids.filter(id => !pending.has(id)),
        failed,
      );
      for (const [id, { done }] of active) {
        if (failed.includes(id)) done.reject(failedWrite());
        else done.resolve();
      }
    } catch (error) {
      log.warn(`NiBUS ${device.address}: запись свойств ${ids.join(', ')}`, toErrorMessage(error));
      for (const { done } of active.values()) done.reject(failedWrite());
      if (isCurrent() && device.connection === connection)
        publish(
          ids.filter(id => !pending.has(id)),
          ids,
        );
    } finally {
      active.clear();
    }
  };

  let tail = Promise.resolve();
  const enqueue = (brightnessOnly: boolean) => {
    tail = tail
      .then(() => flush(brightnessOnly))
      .catch(error => {
        log.warn('NiBUS: ошибка публикации свойств', toErrorMessage(error));
      });
  };
  const schedule = debounce(() => enqueue(false), 400, { maxWait: 1000 });

  return {
    connection,
    async set(name: string, value: ValueType) {
      try {
        checkDevice();
        if (!writable.has(name)) throw new Error(`Unknown or read-only property: ${name}`);
        const id = device.getId(name);
        Object.assign(device, { [name]: value });
        preview(name);
        if (!device.isDirty(id) && !active.has(id) && !pending.has(id)) return;
        const queued = pending.get(id);
        const done = queued?.done ?? new Deferred();
        pending.set(id, { name, value, done });
        // The renderer already paces brightness. Queue only one turn behind a busy device.
        if (name !== 'brightness') schedule();
        else if (!queued) enqueue(true);
        return done.promise;
      } catch (error) {
        log.warn(`NiBUS ${device.address}: ${name}`, toErrorMessage(error));
        throw failedWrite();
      }
    },
    async wait() {
      const tasks = [...active.values(), ...pending.values()].map(({ done }) => done.promise);
      schedule.flush();
      await Promise.all(tasks);
    },
  };
}
