import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import type { ScreenConfigurator } from '@novastar/screen';

import type {
  CalibrationCard,
  CardCalibrationRequest,
  CardCalibrationResult,
} from '/@common/cardCalibration';
import { classicCardKey, type ClassicCardProgress } from '/@common/classicReceivingCard';

import {
  describeError,
  progressReporter,
  targetLabel,
  validateTargets,
} from './classicReceivingCard';
import { readClassicSnapshot } from './classicTopology';
import type { TaurusLayout } from './taurusLayout';

// The Taurus login survives successive short TCP/5200 connections. A replacement
// login or a newly opened USB controller must never inherit an earlier preview.
interface PendingCalibration {
  token: string;
  next: 'load' | 'save';
  connectionId: string;
  revision: string;
  cards: CalibrationCard[];
}

const pending = new WeakMap<object, PendingCalibration>();

export function invalidateCalibration(owner: object) {
  pending.delete(owner);
}

export class CalibrationChangedError extends Error {
  constructor() {
    super('Данные коррекции устарели. Проверьте платы заново.');
  }
}

export async function runCardCalibration(
  controller: ScreenConfigurator,
  request: CardCalibrationRequest,
  assertCurrent: () => void,
  onProgress: (progress: ClassicCardProgress) => void,
  taurus?: TaurusLayout,
): Promise<CardCalibrationResult> {
  const { stage, connectionId, expectedRevision } = request;
  if (stage !== 'check' && stage !== 'load' && stage !== 'save')
    throw new TypeError('Неизвестный этап коррекции');
  if (stage === 'save' && request.confirmSave !== true)
    throw new TypeError('Подтвердите сохранение коррекции во флеш-память');
  const targets = validateTargets(request.targets);
  const owner = taurus?.owner ?? controller;
  const previous = pending.get(owner);
  if (
    stage !== 'check' &&
    (!previous ||
      previous.next !== stage ||
      previous.token !== request.token ||
      previous.connectionId !== connectionId ||
      previous.revision !== expectedRevision ||
      !isDeepStrictEqual(
        previous.cards.map(card => card.target),
        targets,
      ))
  )
    throw new CalibrationChangedError();

  // Consume the authorization before I/O, including on an ambiguous timeout.
  // Never replay a load or a flash command after a failed transfer.
  invalidateCalibration(owner);
  assertCurrent();
  taurus?.check(expectedRevision);
  const current = taurus
    ? taurus.state.current
    : await readClassicSnapshot(controller, expectedRevision);
  const known = new Set(current.targets.map(classicCardKey));
  for (const target of targets) {
    if (!known.has(classicCardKey(target)))
      throw new RangeError(`Карты ${targetLabel(target)} нет в текущей схеме`);
  }

  const report = progressReporter(targets.length, onProgress);
  const cards: CalibrationCard[] = [];
  for (const [index, target] of targets.entries()) {
    assertCurrent();
    report('check', index);
    try {
      const card = await controller.inspectReceivingCardCalibration(target);
      if (classicCardKey(card.target) !== classicCardKey(target))
        throw new CalibrationChangedError();
      cards.push(card);
    } catch (cause) {
      if (cause instanceof CalibrationChangedError) throw cause;
      throw new Error(
        `Не удалось проверить платы карты ${targetLabel(target)}. ${describeError(cause)}`,
        { cause },
      );
    }
    assertCurrent();
    report('check', index, 1);
  }
  const ready = cards.every(card => card.flash.status === 'ready');
  if (stage === 'check' && !ready) return { stage, cards };
  if (stage !== 'check') {
    // All destinations, not just the first, must still have the same slots,
    // checksums, verification level and source as the operator saw.
    if (!ready || !isDeepStrictEqual(previous?.cards, cards)) throw new CalibrationChangedError();
    if (taurus) await taurus.recheck();
    else await readClassicSnapshot(controller, expectedRevision);
    const phase = stage === 'load' ? 'write' : 'save';
    for (const [index, target] of targets.entries()) {
      assertCurrent();
      report(phase, index);
      try {
        if (stage === 'load') {
          const loaded = await controller.restoreReceivingCardCalibration(target, {
            persist: false,
          });
          if (
            !isDeepStrictEqual(loaded.flash, cards[index].flash) ||
            !isDeepStrictEqual(loaded.source, cards[index].source)
          )
            throw new CalibrationChangedError();
        } else {
          await controller.persistReceivingCardCalibration(target);
        }
      } catch (cause) {
        const action =
          stage === 'load'
            ? 'Загрузка в память не подтверждена'
            : 'Сохранение во флеш-память не подтверждено';
        throw new Error(
          `Карта ${targetLabel(target)}. ${action}. Завершено карт: ${index} из ${targets.length}. ${describeError(cause)}`,
          { cause },
        );
      }
      assertCurrent();
      report(phase, index, 1);
    }
    if (stage === 'save') return { stage, cards };
  }
  const token = randomUUID();
  pending.set(owner, {
    token,
    next: stage === 'check' ? 'load' : 'save',
    connectionId,
    revision: expectedRevision,
    cards,
  });
  return { stage, cards, token };
}
