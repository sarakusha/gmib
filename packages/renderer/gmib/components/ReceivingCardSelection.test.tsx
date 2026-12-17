import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import ReceivingCardSelection from './ReceivingCardSelection';

it('selects only the addressed sender and port, including partially selected ports', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const onChange = vi.fn();
  const targets = [
    { sender: 1, port: 0, receivingCard: 0 },
    { sender: 0, port: 0, receivingCard: 1 },
    { sender: 0, port: 0, receivingCard: 0 },
  ];
  try {
    act(() =>
      root.render(
        <ReceivingCardSelection
          targets={targets}
          selected={new Set(['0:0:1', '1:0:0'])}
          onChange={onChange}
          disabled={false}
          selectByPort
        />,
      ),
    );
    const checkbox = (label: string) =>
      container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    expect(checkbox('Контроллер 1, порт 1').dataset.indeterminate).toBe('true');
    act(() => checkbox('Контроллер 1, порт 1').click());
    expect(onChange).toHaveBeenLastCalledWith(new Set(['0:0:0', '0:0:1', '1:0:0']));
    act(() => checkbox('Контроллер 2, порт 1').click());
    expect(onChange).toHaveBeenLastCalledWith(new Set(['0:0:1']));
  } finally {
    act(() => root.unmount());
  }
});
