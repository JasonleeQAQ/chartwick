// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { morePlugins } from '../chart/plugins';
import type { ChartCellState } from '../chart/state';
import { docs, type DocsApi } from '../core/docs';
import { Resender } from '../core/docs-later';
import { prefs } from '../core/store';
import { waiting } from '../core/waiting';
import { ApiError } from '../net/api-first';
import type { Doc } from '../net/types';
import { applyState } from './edits';
import { mergeLayout } from './merge';
import { defaultLayout, type LayoutDoc } from './model';
import { workspace } from './workspace';

vi.mock('./cell', () => ({
  Cell: class {
    el = document.createElement('div');
    chart = null;
    broken = false;
    left = [];
    group = null;
    constructor(readonly state: ChartCellState) {}
    get id(): string {
      return this.state.id;
    }
    snapshot = (): ChartCellState => ({ ...this.state });
    show(): void {}
    destroy(): void {}
    setTheme(): void {}
    setLeft(): void {}
    setGroup(): void {}
  },
}));

const server = new Map<string, Doc<LayoutDoc>>();
/** What stands between the page and the server */
let line: () => Promise<void>;
const cut = (): Promise<void> => Promise.reject(new TypeError('Failed to fetch'));
const api = {
  list: async () => [...server.values()],
  get: async (_: string, id: string) => {
    await line();
    const d = server.get(id);
    if (!d) throw new ApiError(404, 'not found');
    return d;
  },
  put: async (_: string, id: string, rev: number, data: LayoutDoc) => {
    await line();
    const cur = server.get(id);
    if ((cur?.rev ?? 0) !== rev) throw new ApiError(409, 'conflict', undefined, { doc: cur ?? null });
    const next = { id, rev: rev + 1, updatedAt: Date.now() / 1000, data: structuredClone(data) };
    server.set(id, next);
    return next;
  },
  del: async () => undefined,
} as unknown as DocsApi;

const mine = (): ChartCellState => workspace.snapshot().charts[0];
const stored = (): ChartCellState | undefined => server.get('a')?.data.charts[0];
/** As the user does it: on screen, and stored by itself soon after */
function change(what: Partial<ChartCellState>): Promise<boolean> {
  Object.assign((workspace as unknown as { cells: Array<{ state: ChartCellState }> }).cells[0].state, what);
  return workspace.store();
}
function overAndBack(): void {
  workspace.open('b');
  workspace.open('a');
}
/** Another device stores this. */
function others(id: string, what: Partial<ChartCellState>): void {
  const d = server.get(id) as Doc<LayoutDoc>;
  const data = { ...d.data, charts: d.data.charts.map((c) => ({ ...c, ...what })) };
  server.set(id, { ...d, rev: d.rev + 1, updatedAt: Date.now() / 1000, data });
  docs.receive({ type: 'doc_changed', kind: 'layout', id, rev: d.rev + 1 } as never);
}

let sender: Resender;
beforeEach(async () => {
  vi.useFakeTimers();
  line = async () => undefined;
  // Cells are made anew when their state changes, as these here have no chart that could take it over.
  morePlugins.expected = true;
  Object.assign(docs, { api });
  for (const id of ['a', 'b']) server.set(id, { id, rev: 1, updatedAt: 1, data: defaultLayout(id, { symbol: 'US:TEST', tf: '1D' }) });
  docs.useKeeper((sender = new Resender(docs)));
  workspace.useMerge(mergeLayout, applyState);
  await workspace.mount();
  workspace.open('b');
  workspace.open('a');
  await vi.advanceTimersByTimeAsync(10);
});
afterEach(() => {
  workspace.unmount();
  docs.reset();
  server.clear();
  localStorage.clear();
  waiting.parts.clear();
  morePlugins.expected = false;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('a layout opened again without a connection is as it was left, and both changes are stored', async () => {
  line = cut;
  void change({ tf: '4h' });
  await vi.advanceTimersByTimeAsync(100);
  overAndBack();
  expect(mine().tf).toBe('4h');
  void change({ type: 'line' });
  await vi.advanceTimersByTimeAsync(100);
  line = async () => undefined;
  sender.resend();
  await vi.advanceTimersByTimeAsync(100);
  expect(stored()).toMatchObject({ tf: '4h', type: 'line' });
  expect(mine()).toMatchObject({ tf: '4h', type: 'line' });
});

it.each(['before it is sent again', 'after it'])('what was done without a connection and taken back %s does not stay', async (when) => {
  line = cut;
  // Where it was scrolled to is of this page alone, and is not compared with what the server has.
  void change({ ...(when === 'after it' ? {} : { tf: '4h' }), range: { from: 1, to: 2 } });
  await vi.advanceTimersByTimeAsync(100);
  const back = (): Promise<boolean> => change({ tf: '1D', range: undefined });
  if (when !== 'after it') void back();
  await vi.advanceTimersByTimeAsync(100);
  line = async () => undefined;
  sender.resend();
  await vi.advanceTimersByTimeAsync(100);
  if (when === 'after it') {
    expect(stored()?.range).toEqual({ from: 1, to: 2 });
    void back();
  }
  await vi.advanceTimersByTimeAsync(2000);
  expect(mine().tf).toBe('1D');
  expect(stored()?.tf).toBe('1D');
  expect(stored()?.range).toBeUndefined();
  expect(docs.failed.size).toBe(0);
});

it('the same while the answer is on its way', async () => {
  line = () => new Promise((r) => setTimeout(r, 300));
  void change({ tf: '4h' });
  await vi.advanceTimersByTimeAsync(50);
  overAndBack();
  expect(mine().tf).toBe('4h');
  void change({ type: 'line' });
  await vi.advanceTimersByTimeAsync(2000);
  expect(stored()).toMatchObject({ tf: '4h', type: 'line' });
  expect(mine()).toMatchObject({ tf: '4h', type: 'line' });
});

it('what another device changes meanwhile is kept as well', async () => {
  line = cut;
  void change({ tf: '4h' });
  await vi.advanceTimersByTimeAsync(100);
  workspace.open('b');
  line = async () => undefined;
  others('a', { symbol: 'US:MSFT' });
  await vi.advanceTimersByTimeAsync(10);
  workspace.open('a');
  expect(mine().tf).toBe('4h');
  void change({ type: 'line' });
  sender.resend();
  await vi.advanceTimersByTimeAsync(2000);
  const all = { symbol: 'US:MSFT', tf: '4h', type: 'line' };
  expect(stored()).toMatchObject(all);
  expect(mine()).toMatchObject(all);
});

it('a closed layout that another device changes during a write is shown with that change', async () => {
  line = () => new Promise((r) => setTimeout(r, 300));
  void change({ tf: '4h' });
  await vi.advanceTimersByTimeAsync(301);
  void change({ type: 'line' });
  workspace.open('b');
  await vi.advanceTimersByTimeAsync(299);
  others('a', { symbol: 'US:MSFT' });
  await vi.advanceTimersByTimeAsync(2000);
  workspace.open('a');
  expect(mine()).toMatchObject({ symbol: 'US:MSFT', tf: '4h', type: 'line' });
});

it('a save by hand that failed is not what is stored', async () => {
  vi.spyOn(prefs, 'get').mockImplementation((key, or) => (key === 'layoutAutosave' ? false : or) as never);
  line = cut;
  const saved = change({ tf: '4h' });
  await vi.advanceTimersByTimeAsync(100);
  expect(await saved).toBe(false);
  overAndBack();
  expect(mine().tf).toBe('1D');
});

it.each([['no connection', undefined], ['no room', 507], ['too large', 413], ['refused', 400]])('"Save" after a failure (%s) sends it again, and says that it is stored only when it is', async (_, status) => {
  line = status ? () => Promise.reject(new ApiError(status, 'no')) : cut;
  void change({ tf: '4h' });
  await vi.advanceTimersByTimeAsync(100);
  const inVain = workspace.store();
  await vi.advanceTimersByTimeAsync(100);
  expect(await inVain).toBe(false);
  expect(stored()?.tf).toBe('1D');
  line = async () => undefined;
  const saved = workspace.store();
  await vi.advanceTimersByTimeAsync(100);
  expect(await saved).toBe(true);
  expect(stored()?.tf).toBe('4h');
  expect(docs.failed.size).toBe(0);
});

it('what failed before autosave was switched off, and then by hand as well, is still unsaved', async () => {
  line = cut;
  void change({ tf: '4h' });
  await vi.advanceTimersByTimeAsync(100);
  vi.spyOn(prefs, 'get').mockImplementation((key, or) => (key === 'layoutAutosave' ? false : or) as never);
  const type = mine().type;
  void change({ type: 'line' });
  await vi.advanceTimersByTimeAsync(100);
  Object.assign((workspace as unknown as { cells: Array<{ state: ChartCellState }> }).cells[0].state, { type });
  expect(docs.failed.size).toBe(0);
  expect(workspace.unsaved).toBe(true);
});
