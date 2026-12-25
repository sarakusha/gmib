import isEqual from 'lodash/isEqual';
import { useEffect, useState } from 'react';

import type { Screen } from '/@common/novastar';

import { type ScreenParameter, useUpdateScreensMutation } from '../api/novastar';

const EDIT_DELAY_MS = 200;
const CONFIRMATION_WAIT_MS = 2000;
const UNCONFIRMED = 'Запись не подтверждена';

function failureMessage(reason: unknown): string {
  if (!reason || typeof reason !== 'object') return UNCONFIRMED;
  const status =
    'originalStatus' in reason
      ? reason.originalStatus
      : 'status' in reason
        ? reason.status
        : undefined;
  switch (status) {
    case 400:
      return 'Проверьте параметры';
    case 401:
    case 403:
      return 'Нет доступа';
    case 404:
      return 'Контроллер не найден';
    case 409: {
      const message = 'data' in reason ? reason.data : undefined;
      if (message === 'Выполняется настройка контроллера') return 'Идёт настройка';
      if (message === 'Топология экрана ещё не загружена') return 'Схема не загружена';
      if (message === 'У экрана нет портов') return message;
      if (message === 'Контроллер отключён') return message;
      if (message === 'Соединение с контроллером изменилось') return 'Соединение изменилось';
      return 'Запись недоступна';
    }
    case 500:
      return 'Ошибка передачи';
    case 504:
      return 'Нет ответа контроллера';
    case 'FETCH_ERROR':
      return 'Нет связи с GMIB';
    case 'TIMEOUT_ERROR':
      return 'Нет ответа GMIB';
    default:
      return UNCONFIRMED;
  }
}

type Edit<T> = { apply: (previous: T) => T; due: number };

// Keep edits out of the shared device snapshot. A queued channel change must be
// applied to the latest reading, even if a previous RGBV write just failed.
export default function useClassicScreenWrite<K extends ScreenParameter>(
  path: string,
  screen: number,
  name: K,
  confirmed: Screen[K],
) {
  type Value = NonNullable<Screen[K]>;
  const [write] = useUpdateScreensMutation();
  const [draft, setDraft] = useState<Edit<Value>>();
  const [request, setRequest] = useState<{ value: Value; confirmBy?: number }>();
  const [error, setError] = useState<string>();

  const edit = (apply: Edit<Value>['apply']) => {
    const due = Date.now() + EDIT_DELAY_MS;
    setError(undefined);
    setDraft(previous => ({
      due,
      apply: previous ? value => apply(previous.apply(value)) : apply,
    }));
  };

  useEffect(() => {
    if (!draft) return;
    if (confirmed == null) {
      setDraft(undefined);
      return;
    }
    if (request) return;
    const timer = window.setTimeout(
      () => {
        const value = draft.apply(confirmed);
        setDraft(undefined);
        setRequest({ value });
        setError(undefined);
        void write({ path, screen, name, value })
          .unwrap()
          .then(
            () => setRequest({ value, confirmBy: Date.now() + CONFIRMATION_WAIT_MS }),
            reason => {
              setRequest(undefined);
              setError(failureMessage(reason));
            },
          );
      },
      Math.max(0, draft.due - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [confirmed, draft, name, path, request, screen, write]);

  // Older masters may return HTTP 200 without an ACK. Only the screen event
  // or a new device snapshot can confirm the requested value.
  useEffect(() => {
    if (request?.confirmBy === undefined) return;
    if (isEqual(confirmed, request.value)) {
      setRequest(undefined);
      return;
    }
    const timer = window.setTimeout(
      () => {
        setRequest(undefined);
        setError(UNCONFIRMED);
      },
      Math.max(0, request.confirmBy - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [confirmed, request]);

  const base = request?.value ?? confirmed;
  return {
    value: draft && base != null ? draft.apply(base) : base,
    dirty: Boolean(draft || request),
    error: draft ? undefined : error,
    edit,
  };
}
