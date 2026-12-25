import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SchedulerTabProps, default as SharedTab } from '../../common/SchedulerTab';
import type {
  PlayerSchedulerAction,
  PlayerSchedulerJob,
  PlayerSchedulerJobInput,
} from '/@common/scheduler';
import type { Playlist } from '/@common/playlist';

const state = vi.hoisted((): { version: string; remote: boolean; kind: 'cron' | 'once' } => ({
  version: '5.7.7',
  remote: true,
  kind: 'cron',
}));
const { observeForm } = vi.hoisted(() => ({ observeForm: vi.fn() }));
vi.mock('/@common/remote', () => ({
  get version() {
    return state.version;
  },
  get isRemoteSession() {
    return state.remote;
  },
}));
vi.mock('../utils', () => ({ sourceId: 1 }));
vi.mock('../api/playlists', () => ({ useGetPlaylists: () => ({ data: [] }) }));
vi.mock('../api/scheduler', () => ({
  useGetSchedulerJobsQuery: () => ({ data: [] }),
  useCreateSchedulerJobMutation: () => [vi.fn()],
  useUpdateSchedulerJobMutation: () => [vi.fn()],
  useDeleteSchedulerJobMutation: () => [vi.fn()],
  useRunSchedulerJobMutation: () => [vi.fn(), {}],
}));
vi.mock('../../common/SchedulerTab', () => ({
  default: (
    props: SchedulerTabProps<
      PlayerSchedulerJob,
      PlayerSchedulerJobInput,
      PlayerSchedulerAction,
      Playlist[]
    >,
  ) => {
    observeForm(props);
    return props.renderActionFields({
      values: props.createInitialValues(state.kind),
      setValues: vi.fn(),
      kind: state.kind,
      related: [],
    });
  },
}));
import SchedulerTab from './SchedulerTab';
beforeEach(() => {
  state.version = '5.7.7';
  state.remote = true;
  state.kind = 'cron';
});
it.each([
  ['5.7.6', false],
  ['5.7.7', true],
  ['5.8.0', true],
])('gates expiry controls on remote %s', (version, supported) => {
  state.version = version;
  const html = renderToStaticMarkup(<SchedulerTab />);
  expect(html.includes('Действует до')).toBe(supported);
  expect(html).not.toContain('Остановить воспроизведение по окончании');
});
it('keeps local expiry controls available before release versioning', () => {
  state.version = '5.7.6';
  state.remote = false;
  expect(renderToStaticMarkup(<SchedulerTab />)).toContain('Действует до');
});
it('does not offer expiry for single-occurrence tasks', () => {
  state.kind = 'once';
  expect(renderToStaticMarkup(<SchedulerTab />)).not.toContain('Действует до');
});

it('requires a positive whole item number when editing a play-item job', () => {
  renderToStaticMarkup(<SchedulerTab />);
  const props: SchedulerTabProps<
    PlayerSchedulerJob,
    PlayerSchedulerJobInput,
    PlayerSchedulerAction,
    Playlist[]
  > = observeForm.mock.lastCall![0];
  const values = props.normalizeActionChange(props.createInitialValues('cron'), 'play-item');
  expect(values.itemNumber).toBe(1);
  expect(props.isSubmitEnabled(values)).toBe(true);
  for (const itemNumber of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
    expect(props.isSubmitEnabled({ ...values, itemNumber })).toBe(false);
});

it('disables submission after removing the last selected second and enables it after reselecting', async () => {
  renderToStaticMarkup(<SchedulerTab />);
  const props: SchedulerTabProps<
    PlayerSchedulerJob,
    PlayerSchedulerJobInput,
    PlayerSchedulerAction,
    Playlist[]
  > = observeForm.mock.lastCall![0];
  const { default: CommonTab } = await vi.importActual<{ default: typeof SharedTab }>(
    '../../common/SchedulerTab',
  );
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    act(() => root.render(<CommonTab {...props} dialogKind="cron" supportsSecondsAndPriority />));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const buttons = Array.from(dialog.querySelectorAll('button'));
    const ok = buttons.find(button => button.textContent === 'Ok')!;
    const second = buttons.find(button => button.textContent === '0')!;
    expect(ok.disabled).toBe(false);
    act(() => second.click());
    expect(dialog.textContent).toContain('Выберите хотя бы одно значение в поле «Секунды»');
    expect(ok.disabled).toBe(true);
    act(() => second.click());
    expect(ok.disabled).toBe(false);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
