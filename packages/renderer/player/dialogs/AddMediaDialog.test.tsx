import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import AddMediaDialog from './AddMediaDialog';

const filenames = ['Финал.mp4', 'Trailer.MOV', 'Старт.avi'];
vi.mock('../api/media', () => ({
  useGetMedia: () => ({ data: filenames.map(filename => ({ filename, md5: filename })) }),
}));
vi.mock('../api/playlists', () => ({ useInsertMediaMutation: () => [vi.fn()] }));
vi.mock('../components/MediaItem', () => ({
  default: ({ media }: { media: { filename: string } }) => <li>{media.filename}</li>,
}));

let root: ReturnType<typeof createRoot>;
let input: HTMLInputElement;

beforeEach(() => {
  vi.useFakeTimers();
  root = createRoot(document.createElement('div'));
  act(() => root.render(<AddMediaDialog open id={1} onClose={vi.fn()} />));
  input = document.querySelector<HTMLInputElement>('[role="dialog"] input[aria-label="search"]')!;
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

function search(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // Let the list finish collapsing rows excluded by the filter.
  act(() => {
    vi.runOnlyPendingTimers();
  });
  return Array.from(document.querySelectorAll('[role="dialog"] li'), row => row.textContent);
}

it.each([
  ['финал', 'Финал.mp4'],
  ['Финал', 'Финал.mp4'],
  ['ФИНАЛ', 'Финал.mp4'],
  ['иНа', 'Финал.mp4'],
  ['TRaiL', 'Trailer.MOV'],
  ['.MP4', 'Финал.mp4'],
])('matches %s without changing the text in the search field', (query, expected) => {
  expect(search(query)).toEqual([expected]);
  expect(input.value).toBe(query);
});

it('restores all files in order after clearing a search with no matches', () => {
  expect(search('нет')).toEqual([]);
  expect(search('')).toEqual(filenames);
});
