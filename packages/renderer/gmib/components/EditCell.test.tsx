import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import EditCell from './EditCell';

it('highlights only unsaved changes when the device value arrives after mount', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const row = document.createElement('tr');
  document.body.appendChild(row);
  const root = createRoot(row);
  const render = (value?: string, dirty = false) => {
    act(() => root.render(<EditCell name="ntpServer1" value={value} dirty={dirty} />));
    return getComputedStyle(row.querySelector('.MuiInput-root')!).fontWeight;
  };
  try {
    render();
    expect(render('pool.ntp.org')).toBe('normal');
    expect(render('time.example.org', true)).toBe('bold');
    expect(render('time.example.org')).toBe('normal');
  } finally {
    act(() => root.unmount());
    row.remove();
    vi.unstubAllGlobals();
  }
});
