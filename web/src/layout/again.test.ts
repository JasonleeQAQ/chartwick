// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { morePlugins } from '../chart/plugins';
import type { ChartCellState } from '../chart/state';
import { docs, type DocsApi } from '../core/docs';
import { Resender } from '../core/docs-later';
import { prefs } from '../core/store';
import { waiting } from '../core/waiting';
import { ApiError } from '../net/api-first';
import type { Doc } from '../net/types';
import { applyState } from './edits';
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
/** What holds its answer to a write up */
let back: () => Promise<void>;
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
    if ((cur?.rev ?? 0) !== rev) {
      await back();
      throw new ApiError(409, 'conflict', undefined, { doc: cur ?? null });
    }
    const next = { id, rev: rev + 1, updatedAt: Date.now() / 1000, data: structuredClone(data) };
    server.set(id, next);
    await back();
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
  line = back = async () => undefined;
  // Cells are made anew when their state changes, as these here have no chart that could take it over.
  morePlugins.expected = true;
  Object.assign(docs, { api });
  for (const id of ['a', 'b']) server.set(id, { id, rev: 1, updatedAt: 1, data: defaultLayout(id, { symbol: 'US:TEST', tf: '1D' }) });
  docs.useKeeper((sender = new Resender(docs)));
  workspace.useApply(applyState);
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

/** What comes after the first picture is not there: in the first seconds of a page, or for good when it could not be loaded. */
describe('changed here and by another device while the later part is missing', () => {
  const auto = (on: boolean): void => void vi.spyOn(prefs, 'get').mockImplementation((key, or) => (key === 'layoutAutosave' ? on : or) as never);
  const both = { symbol: 'US:MSFT', tf: '4h' };
  /** As the user does it; it is stored 0.9 s later. */
  const here = (what: Partial<ChartCellState> = { tf: '4h' }): void => {
    Object.assign((workspace as unknown as { cells: Array<{ state: ChartCellState }> }).cells[0].state, what);
    workspace.saveSoon();
  };
  beforeEach(() => void Object.assign(workspace, { apply: null }));

  it('here first: both are on screen at once, and stored', async () => {
    here();
    others('a', { symbol: 'US:MSFT' });
    await vi.advanceTimersByTimeAsync(100);
    expect(mine()).toMatchObject(both);
    await vi.advanceTimersByTimeAsync(2000);
    expect(stored()).toMatchObject(both);
  });

  it.each([100, 950])('there first, and here after %s ms, while that is being read', async (ms) => {
    line = () => new Promise((r) => setTimeout(r, 1000));
    others('a', { symbol: 'US:MSFT' });
    await vi.advanceTimersByTimeAsync(ms);
    here();
    await vi.advanceTimersByTimeAsync(950);
    expect(mine().tf).toBe('4h');
    await vi.advanceTimersByTimeAsync(8000);
    expect(mine()).toMatchObject(both);
    expect(stored()).toMatchObject(both);
  });

  it('there while the write from here is on its way, and here taken back before the answer', async () => {
    line = () => new Promise((r) => setTimeout(r, 300));
    here();
    await vi.advanceTimersByTimeAsync(1000);
    others('a', { symbol: 'US:MSFT' });
    await vi.advanceTimersByTimeAsync(300);
    here({ tf: '1D' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(stored()).toMatchObject({ symbol: 'US:MSFT', tf: '1D' });
    expect(mine()).toMatchObject({ symbol: 'US:MSFT', tf: '1D' });
  });

  it('here without a connection', async () => {
    line = cut;
    here();
    await vi.advanceTimersByTimeAsync(1000);
    line = async () => undefined;
    others('a', { symbol: 'US:MSFT' });
    await vi.advanceTimersByTimeAsync(100);
    expect(mine()).toMatchObject(both);
    here({ type: 'line' });
    sender.resend();
    await vi.advanceTimersByTimeAsync(3000);
    expect(mine()).toMatchObject({ ...both, type: 'line' });
    expect(stored()).toMatchObject({ ...both, type: 'line' });
  });

  it.each([0, 500])('here without a connection, and taken back %s ms before that is sent again', async (ms) => {
    line = cut;
    here();
    await vi.advanceTimersByTimeAsync(1000);
    line = () => new Promise((r) => setTimeout(r, 1500));
    if (ms === 0) sender.resend();
    here({ tf: '1D' });
    await vi.advanceTimersByTimeAsync(ms);
    if (ms > 0) sender.resend();
    await vi.advanceTimersByTimeAsync(20_000);
    expect([mine().tf, stored()?.tf]).toEqual(['1D', '1D']);
  });

  it('here and taken back, both without a connection, and there after it', async () => {
    line = cut;
    here();
    await vi.advanceTimersByTimeAsync(1000);
    here({ tf: '1D' });
    await vi.advanceTimersByTimeAsync(1000);
    line = async () => undefined;
    others('a', { symbol: 'US:MSFT' });
    await vi.advanceTimersByTimeAsync(10);
    sender.resend();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(mine()).toMatchObject({ symbol: 'US:MSFT', tf: '1D' });
    expect(stored()).toMatchObject({ symbol: 'US:MSFT', tf: '1D' });
  });

  it('here without a connection, and there twice: before that is sent again, and while it is', async () => {
    line = cut;
    here();
    await vi.advanceTimersByTimeAsync(1000);
    line = back = () => new Promise((r) => setTimeout(r, 300));
    others('a', { symbol: 'US:MSFT' });
    await vi.advanceTimersByTimeAsync(700);
    expect(mine()).toMatchObject(both);
    sender.resend();
    await vi.advanceTimersByTimeAsync(950);
    others('a', { symbol: 'US:NVDA' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(stored()).toMatchObject({ symbol: 'US:NVDA', tf: '4h' });
    expect(mine()).toMatchObject({ symbol: 'US:NVDA', tf: '4h' });
  });

  it('without autosave: "Save" stores both', async () => {
    auto(false);
    here();
    others('a', { symbol: 'US:MSFT' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mine()).toMatchObject(both);
    expect(stored()?.tf).toBe('1D');
    expect(workspace.unsaved).toBe(true);
    void workspace.store();
    await vi.advanceTimersByTimeAsync(100);
    expect(stored()).toMatchObject(both);
  });

  it.each([true, false])('where this page was scrolled to stays, with autosave %s', async (on) => {
    auto(on);
    here({ range: { from: 1, to: 2 }, barSpacing: 9 });
    others('a', { symbol: 'US:MSFT', range: { from: 5, to: 6 }, barSpacing: 3 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(mine()).toMatchObject({ symbol: 'US:MSFT', range: { from: 1, to: 2 }, barSpacing: 9 });
  });
});
