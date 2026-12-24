import type { ComparePlugin } from '../chart/compare/manager';
import type { ChartController } from '../chart/controller';
import { MAIN } from '../chart/panes';
import { fullSettings } from '../chart/settings';
import type { ChartCellState } from '../chart/state';
import { docs } from '../core/docs';
import { t } from '../core/i18n';
import { deepEqual } from '../core/equal';
import { stillLeft, type Left } from '../core/left';
import type { UndoEntry } from '../core/undo';
import { indicatorsOf } from '../indicators/manager';
import { arrangement, ARRANGEMENTS, cellCount } from './arrangements';
import type { Cell } from './cell';
import type { GroupId } from './groups';
import { MOST_CELLS, newCell, normalizeLayout, storedLayout, type LayoutDoc, type LayoutSync } from './model';
import { putBack } from './parked';
import { switchAll, type Next } from './step';
import { workspace as ws } from './workspace';

// What the user does to the open layout and to the stored ones. It comes with app/later.ts: nothing of it is needed to show a layout.

// --- Stored layouts --------------------------------------------------------------

/** A stored layout as it is now, for a copy. */
export function copyOf(id: string, name: string): LayoutDoc {
  const d = id === ws.id ? ws.snapshot() : storedLayout(normalizeLayout(ws.stored.get(id)?.data, id));
  return { ...d, name };
}

export async function renameLayout(id: string, name: string): Promise<void> {
  if (id === ws.id) {
    ws.doc = { ...ws.doc, name };
    // Only the name: other changes may still wait for "Save".
    if (ws.last) await ws.put(id, (ws.last = { ...ws.last, name }));
    ws.events.emit('layout', undefined);
    ws.events.emit('layouts', undefined);
    return;
  }
  const d = ws.stored.get(id);
  if (!d) return;
  if (!docs.waits('layout', id)) ws.agreed.set(id, storedLayout(normalizeLayout(d.data)));
  const done = ws.put(id, storedLayout({ ...normalizeLayout(d.data), name }));
  ws.events.emit('layouts', undefined);
  await done;
}

export async function removeLayout(id: string): Promise<void> {
  ws.stored.delete(id);
  if (id === ws.id) {
    ws.saveSoon.cancel();
    ws.id = '';
    ws.openFirst('');
  }
  ws.events.emit('layouts', undefined);
  await docs.del('layout', id);
}

// --- What could not be restored -------------------------------------------------------

/** By chart; what is of the layout itself comes last and without one. */
export function leftOver(): Array<{ cell?: Cell; n: number; left: readonly Left[] }> {
  const { left = [], unread = [] } = ws.doc;
  const own = [...stillLeft(ws.doc, left), ...unread.map((raw): Left => ({ path: ['unread'], raw }))];
  return [...ws.cells.map((cell, i) => ({ cell, n: i + 1, left: cell.left })), { n: 0, left: own }].filter((x) => x.left.length > 0);
}

/** A cell whose chart could not be made */
export const brokenCell = (id: string): Cell | undefined => ws.cells.find((c) => c.id === id && c.broken);

/** The user does not want it any more. */
export function dropLeft(cell: Cell | undefined, list: readonly Left[]): void {
  if (cell) cell.dropLeft(list);
  else {
    const gone = list.map((l) => l.raw);
    ws.doc = { ...ws.doc, left: ws.doc.left?.filter((l) => !list.includes(l)), unread: ws.doc.unread?.filter((x) => !gone.includes(x)) };
    if (!ws.doc.unread?.length) delete ws.doc.unread;
  }
  ws.events.emit('left', undefined);
  ws.saveSoon();
}

// --- Arrangement -------------------------------------------------------------------

export function setArrangement(id: string): void {
  if (id === ws.doc.grid) return;
  const n = cellCount(arrangement(id).tree);
  // Back to what it was just before: the same as the step back.
  const { last } = ws.undo;
  if (last && shrunk.get(last) === id) return ws.undo.undo();
  if (n >= ws.cells.length) grow(id);
  else {
    // The active chart is the one the user looks at: it must not be the one that goes.
    const kept = ws.at < n ? ws.cells.slice(0, n) : [...ws.cells.slice(0, n - 1), ws.cells[ws.at]];
    const gone = ws.cells.filter((c) => !kept.includes(c));
    takeAway(gone, id, t('layout.arrangement'), true);
  }
}

/** To an arrangement for as many charts or more, with those of `spare` first. */
function grow(id: string): void {
  const n = cellCount(arrangement(id).tree);
  // One that a step could bring back is that one, and no second with its name.
  while (ws.cells.length < n) {
    const state = ws.spare.shift();
    const cell = state && ws.parked.find(state.id);
    ws.cells.push(cell ? woken(cell) : ws.makeCell(state ?? freshCell()));
  }
  use(id);
}

/** The page may have turned dark while the chart was out of it. */
function woken(cell: Cell): Cell {
  cell.chart?.setTheme(ws.theme());
  return cell;
}

/** The step that took charts away, and the arrangement before it */
const shrunk = new WeakMap<UndoEntry, string>();

/** Shows the cells there are in this arrangement. */
function use(grid: string, sizes?: LayoutDoc['sizes']): void {
  ws.doc = { ...ws.doc, grid, sizes };
  if (!sizes) delete ws.doc.sizes;
  ws.big = false;
  ws.arrange();
  ws.saveSoon();
  ws.events.emit('cells', undefined);
  ws.events.emit('layout', undefined);
}

/** Takes charts out of the layout, a step that can be undone. `spare`: the layout keeps them for a larger arrangement. */
function takeAway(gone: readonly Cell[], grid: string, label: string, spare: boolean): void {
  const before = { cells: ws.cells.slice(), grid: ws.doc.grid, sizes: ws.doc.sizes, active: ws.cells[ws.at] };
  /** This arrangement, or another for so many charts */
  const fits = (id: string, n: number): string | undefined => (cellCount(arrangement(id).tree) === n ? id : ARRANGEMENTS.find((a) => cellCount(a.tree) === n)?.id);
  const show = (active: Cell | undefined, id: string, sizes?: LayoutDoc['sizes']): void => {
    const to = fits(id, ws.cells.length) ?? ws.doc.grid;
    ws.at = Math.max(0, active ? ws.cells.indexOf(active) : 0);
    use(to, to === id ? sizes : undefined);
    ws.events.emit('active', ws.active());
  };
  const go = (): void => {
    const now = ws.cells[ws.at];
    const next = ws.cells.slice(ws.at + 1).find((c) => !gone.includes(c));
    const there = gone.filter((c) => ws.cells.includes(c));
    ws.cells = ws.cells.filter((c) => !gone.includes(c));
    if (gone.some((c) => c.chart && c.chart === ws.view.lead)) ws.view.lead = null;
    if (spare) ws.spare = [...there.map((c) => c.snapshot()), ...ws.spare];
    show(gone.includes(now) ? (next ?? ws.cells.at(-1)) : now, grid);
  };
  // A replay on it would go on out of sight.
  const lost = gone.some((c) => c.chart?.replay);
  go();
  if (lost) {
    gone.forEach((c) => c.destroy());
    // Steps of a chart that is gone would turn to it.
    ws.undo.clear();
    return;
  }
  const entry: UndoEntry = {
    label,
    undo: () => {
      const back = gone.filter((c) => !ws.cells.includes(c));
      if (back.length === 0 || !fits(before.grid, ws.cells.length + back.length)) return;
      ws.cells = putBack(ws.cells, before.cells, back.map(woken));
      ws.spare = ws.spare.filter((s) => !back.some((c) => c.id === s.id));
      show(before.active, before.grid, before.sizes);
    },
    redo: go,
  };
  ws.parked.push(gone, entry);
  if (ws.undo.last?.undo === entry.undo) shrunk.set(ws.undo.last, before.grid);
}

function freshCell(over: Partial<ChartCellState> = {}): ChartCellState {
  const used = new Set([...ws.cells.map((c) => c.id), ...ws.spare.map((s) => s.id), ...ws.parked.ids()]);
  let n = 1;
  while (used.has(`c${n}`)) n++;
  const like = ws.cells[ws.at]?.snapshot();
  // A new chart gets the indicators of the first one, but looks as by default.
  const indicators = structuredClone(ws.cells[0]?.snapshot().indicators ?? []);
  return newCell(`c${n}`, { symbol: like?.symbol, tf: like?.tf, type: like?.type, indicators, ...over });
}

export const canGrow = (): boolean => ws.cells.length < MOST_CELLS;

/** Shows a symbol in one more cell. */
export function openInNewCell(symbol: string): void {
  const n = ws.cells.length + 1;
  const next = ARRANGEMENTS.find((a) => cellCount(a.tree) === n) ?? ARRANGEMENTS.find((a) => cellCount(a.tree) > n);
  if (!next) return;
  ws.spare = [freshCell({ symbol }), ...ws.spare];
  grow(next.id); // not `setArrangement`: right after a chart was closed that brings the closed one back
  ws.setActive(n - 1);
}

/** Takes one chart out; the others move together. */
export function closeCell(c: ChartController): void {
  const cell = ws.cells[ws.indexOf(c)];
  const next = ARRANGEMENTS.find((a) => cellCount(a.tree) === ws.cells.length - 1);
  if (cell && next) takeAway([cell], next.id, t('layout.removeCell'), false);
}

/** Swaps a chart with its neighbour; the charts themselves are not loaded again. */
export function moveCell(c: ChartController, d: -1 | 1): void {
  const i = ws.indexOf(c);
  const to = i + d;
  if (i < 0 || to < 0 || to >= ws.cells.length) return;
  [ws.cells[i], ws.cells[to]] = [ws.cells[to], ws.cells[i]];
  ws.at = to;
  ws.arrange();
  ws.saveSoon();
}

/** Makes another cell show the same chart: symbol, interval, look and indicators. Gives the id of the new chart. */
export function copyCell(c: ChartController, to: number): string | null {
  const old = ws.cells[to];
  if (!old || old.chart === c) return null;
  const { left: _, ...look } = structuredClone(c.snapshot());
  const cell = ws.makeCell({ ...look, id: freshCell().id, group: old.group ?? undefined });
  const swap = (from: Cell, by: Cell): void => {
    const i = ws.cells.indexOf(from);
    if (i < 0) return;
    ws.cells[i] = woken(by);
    ws.arrange();
    ws.saveSoon();
    ws.events.emit('cells', undefined);
    if (i === ws.at) ws.events.emit('active', ws.active());
  };
  const lost = Boolean(old.chart?.replay);
  swap(old, cell);
  if (lost) {
    old.destroy();
    ws.undo.clear();
  } else ws.parked.push([old, cell], { label: t('layout.copyTo'), undo: () => swap(cell, old), redo: () => swap(old, cell) });
  return cell.id;
}

export function evenSizes(): void {
  ws.setSizes(undefined);
  ws.arrange();
}

// --- What the charts share -----------------------------------------------------------

export function setSync(key: keyof LayoutSync, on: boolean): void {
  const turn = (v: boolean): void => {
    if (ws.doc.sync[key] === v) return;
    ws.doc = { ...ws.doc, sync: { ...ws.doc.sync, [key]: v } };
    if (!v && key === 'crosshair') ws.all().forEach((x) => x.syncCrosshair(null));
    ws.saveSoon();
    ws.events.emit('layout', undefined);
  };
  const c = ws.active();
  turn(on);
  if (!on || !c) return;
  if (key === 'time' || key === 'range') ws.view.follow(c);
  if (key === 'symbol' || key === 'interval') follow(ws.all(), key === 'symbol' ? { symbol: c.symbol } : { tf: c.tf }, t('layout.sync'), turn);
}

/** The others show what one of them does. That takes what they showed away, so it is a step that can be undone, with the switch that did it. */
function follow(list: ChartController[], next: Next, label: string, turn: (on: boolean) => void): void {
  const step = switchAll(list, next);
  if (!step) return;
  ws.undo.push({
    label,
    undo: () => {
      turn(false);
      step.undo();
    },
    redo: () => {
      turn(true);
      step.redo();
    },
  });
}

/** A chart that joins a group shows what the group shows. */
export function setGroup(c: ChartController, group: GroupId | null): void {
  const cell = ws.cells.find((x) => x.chart === c);
  if (!cell || cell.group === group) return;
  const was = cell.group;
  const first = group && ws.all().find((x) => ws.groupOf(x) === group);
  const join = (to: GroupId | null): void => {
    cell.setGroup(to);
    ws.saveSoon();
  };
  join(group);
  if (first) follow([c], { symbol: first.symbol, tf: first.tf }, t('layout.group'), (on) => {
    // Unless another device has put it elsewhere since.
    if (cell.group === (on ? was : group)) join(on ? group : was);
  });
}

/** Brings a chart to a stored state without recording it. */
export function applyState(c: ChartController, s: ChartCellState): void {
  const now = c.snapshot();
  if (s.type !== now.type || !deepEqual(s.typeOptions, now.typeOptions)) c.setType(s.type, s.typeOptions?.[s.type]);
  c.settings.replace(fullSettings(s.settings));
  c.plugin<ComparePlugin>('compare')?.restore(s.compares, s.scaleBefore);
  indicatorsOf(c)?.apply(s.indicators);
  if (!deepEqual(s.panes, now.panes)) c.panes.restore(s.panes);
  if (!deepEqual(s.scale, now.scale)) {
    c.scales.set(MAIN, { auto: undefined, mode: undefined, invert: undefined, ratio: undefined, ...s.scale });
  }
  if (!deepEqual(s.secondScales, now.secondScales)) c.scales.restoreSeconds(s.secondScales);
  void c.switchTo({ symbol: s.symbol, tf: s.tf, secondsTf: s.secondsTf, session: s.session, adj: s.adj });
}
