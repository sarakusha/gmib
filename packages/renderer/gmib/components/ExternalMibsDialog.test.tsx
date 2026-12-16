import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ExternalMibInfo } from '/@common/externalMib';
import ExternalMibsDialog from './ExternalMibsDialog';

let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

function renderDialog(items: ExternalMibInfo[], open = true) {
  const callbacks = { onImport: vi.fn(), onRemove: vi.fn(), onClose: vi.fn() };
  act(() => root.render(<ExternalMibsDialog open={open} items={items} {...callbacks} />));
  return callbacks;
}

function click(label: string) {
  const button = [...document.querySelectorAll('button')].find(item => item.textContent === label);
  if (!button) throw new Error(`Missing button: ${label}`);
  act(() => button.click());
}

it('keeps the dialog hidden until requested', () => {
  renderDialog([], false);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('offers import and close when there are no external MIBs', () => {
  const { onImport, onClose, onRemove } = renderDialog([]);
  expect(document.body.textContent).toContain('Внешние MIB не загружены');
  click('Загрузить из файла…');
  // The preload bridge must never receive the React click event.
  expect(onImport.mock.calls).toEqual([[]]);
  expect(onClose).not.toHaveBeenCalled();
  click('Закрыть');
  expect(onClose).toHaveBeenCalledOnce();
  expect(onRemove).not.toHaveBeenCalled();
});

it('shows device metadata and routes each action to its external MIB', () => {
  const { onRemove, onImport } = renderDialog([
    { name: 'Controller', deviceType: 0xc101, version: '2.1', builtIn: true },
    { name: 'Sensor', deviceType: 0x1a, builtIn: false },
  ]);
  const [controller, sensor] = document.querySelectorAll('li');
  expect(controller.textContent).toContain('Controller');
  expect(controller.textContent).toContain('Тип 0xC101 · Версия MIB 2.1');
  expect(sensor.textContent).toContain('Sensor');
  expect(sensor.textContent).toContain('Тип 0x001A · Версия MIB не указана');
  expect(document.body.textContent).toContain('перезапустите GMIB');

  click('Загрузить из файла…');
  expect(onImport.mock.calls).toEqual([[]]);
  click('Вернуть встроенное');
  click('Удалить');
  expect(onRemove.mock.calls).toEqual([['Controller'], ['Sensor']]);
});
