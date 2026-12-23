import type { ChartCellState } from '../chart/state';
import { vetChart } from '../chart/vet';
import { isObj, noteLeft, putBack, stillLeft, vet, type Left } from '../core/left';
import { parseInterval } from '../core/time';
import { arrangement, cellCount, type Sizes } from './arrangements';
import { isGroup } from './groups';

export interface LayoutSync {
  symbol: boolean;
  interval: boolean;
  crosshair: boolean;
  /** Scrolling one chart moves the others to the same time */
  time: boolean;
  /** All charts show the same from–to */
  range: boolean;
  drawings: boolean;
}

export const SYNC_KEYS = ['symbol', 'interval', 'crosshair', 'time', 'range', 'drawings'] as const;

/** A document of kind `layout`. */
export interface LayoutDoc {
  name: string;
  /** Arrangement id */
  grid: string;
  sizes?: Sizes;
  sync: LayoutSync;
  /** Index into `charts` */
  active: number;
  /** May hold more charts than the grid shows; they come back with a larger grid. */
  charts: ChartCellState[];
  /** What stood in the place of a layout or a chart and is none; it stays until the user removes it */
  unread?: unknown[];
  /** Only while it is open: what could not be taken over; it is stored where it was */
  left?: Left[];
}

export const DEFAULT_SYMBOL = 'TVC:SPX';
export const DEFAULT_TF = '1D';
export const MOST_CELLS = 16;

const text = (v: unknown, dflt: string): string => (typeof v === 'string' && v.trim() ? v.trim() : dflt);

export const newCell = (id: string, from?: Partial<ChartCellState>): ChartCellState => ({
  symbol: DEFAULT_SYMBOL,
  tf: DEFAULT_TF,
  type: 'candles',
  indicators: [],
  ...from,
  id,
});

export const defaultLayout = (name: string, first?: Partial<ChartCellState>): LayoutDoc => ({
  name,
  grid: '1',
  sync: { symbol: false, interval: false, crosshair: true, time: false, range: false, drawings: false },
  active: 0,
  charts: [newCell('c1', first)],
});

export function normalizeCell(raw: unknown, id: string): ChartCellState {
  const r = isObj(raw) ? raw : {};
  const cell = newCell(id, vetChart(r, { symbol: DEFAULT_SYMBOL, tf: DEFAULT_TF }));
  if (cell.group !== undefined && !isGroup(cell.group)) {
    cell.left = [...(cell.left ?? []), { path: ['group'], raw: cell.group }];
    delete cell.group;
  }
  return cell;
}

const usableSizes = (v: unknown): boolean => Array.isArray(v) && v.every((n) => typeof n === 'number' && n > 0 && n < 1e6);

/** Any stored layout, also one written by the v1 migration or by hand, as a complete one. */
export function normalizeLayout(raw: unknown, name = ''): LayoutDoc {
  const r = isObj(raw) ? raw : {};
  const left: Left[] = [];
  const unread = Array.isArray(r.unread) ? r.unread.slice() : [];
  if (!isObj(raw) && raw !== null && raw !== undefined) unread.push(raw);
  if (!Array.isArray(r.charts) && r.charts !== null && r.charts !== undefined) unread.push(r.charts);
  const dflt = defaultLayout(text(r.name, name));
  if (r.name !== undefined && r.name !== null && typeof r.name !== 'string') left.push({ path: ['name'], raw: r.name });
  const grid = arrangement(typeof r.grid === 'string' ? r.grid : undefined);
  if (r.grid !== undefined && r.grid !== null && r.grid !== grid.id) left.push({ path: ['grid'], raw: r.grid });
  const stored: unknown[] = Array.isArray(r.charts) ? r.charts : [];
  // No grid shows more, and thousands would keep the page busy for minutes.
  if (stored.length > MOST_CELLS) unread.push(stored.slice(MOST_CELLS));
  const list = stored.slice(0, MOST_CELLS).map((c) => {
    if (isObj(c)) return c;
    if (c !== null) unread.push(c);
    return {};
  });
  const used = new Set<string>();
  const freeId = (): string => {
    let n = 1;
    while (used.has(`c${n}`)) n++;
    return `c${n}`;
  };
  // Ids that are fine stay: drawings and pane states refer to them.
  for (const c of list) if (typeof c.id === 'string') used.add(c.id);
  const seen = new Set<string>();
  const charts = list.map((c) => {
    let id = typeof c.id === 'string' && /^[\w.:~|-]{1,64}$/.test(c.id) ? c.id : '';
    if (!id || seen.has(id)) id = freeId();
    used.add(id);
    seen.add(id);
    return normalizeCell(c, id);
  });
  const need = cellCount(grid.tree);
  while (charts.length < need) {
    const id = freeId();
    used.add(id);
    const like = charts[0];
    charts.push(newCell(id, like && { symbol: like.symbol, tf: like.tf, type: like.type, settings: like.settings }));
  }
  const active = Math.floor(Number(r.active));
  const { unread: _u, left: _l, sizes: _s, ...rest } = r;
  const out: LayoutDoc = {
    ...(rest as object),
    name: dflt.name,
    grid: grid.id,
    sync: { ...dflt.sync, ...(vet(r.sync, Object.fromEntries(SYNC_KEYS.map((k) => [k, (v: unknown) => typeof v === 'boolean'])), ['sync'], left) as Partial<LayoutSync>) },
    active: active >= 0 && active < need ? active : 0,
    charts,
  };
  const sizes = vet(r.sizes, { '*': usableSizes }, ['sizes'], left);
  if (sizes) out.sizes = sizes as Sizes;
  if (unread.length > 0) out.unread = unread;
  if (left.length > 0) out.left = noteLeft(out, left);
  return out;
}

/** What a list says about a stored layout, whatever is stored. */
export function glance(raw: unknown): { name: string; grid: string; symbol: string; tf: string } {
  const l = isObj(raw) ? raw : {};
  const list: unknown[] = Array.isArray(l.charts) ? l.charts : [];
  const c = [list[Number(l.active)], list[0]].find(isObj) ?? {};
  return { name: text(l.name, ''), grid: text(l.grid, '1'), symbol: text(c.symbol, ''), tf: text(c.tf, '') };
}

/** The layout as it is to be stored: what could not be taken over is where it was. */
export function storedLayout(l: LayoutDoc): LayoutDoc {
  const { left = [], ...doc } = l;
  const charts = l.charts.map(({ left: own = [], ...c }) => putBack(c, stillLeft(c, own)));
  return putBack({ ...doc, charts }, stillLeft(doc, left));
}

/** The part of a layout two tabs must agree on; scroll position and zoom are each tab's own. */
export function sharedPart(l: LayoutDoc): unknown {
  return {
    ...l,
    active: 0,
    charts: l.charts.map((c) => {
      const rest: Partial<ChartCellState> = { ...c };
      delete rest.range;
      delete rest.barSpacing;
      return rest;
    }),
  };
}

/** The chart a link asks for (`#symbol=US:AAPL&tf=1D`), null when it is no such link. */
export function chartOfHash(hash: string): { symbol: string; tf?: string } | null {
  if (!hash.startsWith('#symbol=')) return null;
  const q = new URLSearchParams(hash.slice(1));
  const symbol = q.get('symbol')?.trim();
  return symbol ? { symbol, tf: parseInterval(q.get('tf') ?? '') ?? undefined } : null;
}

/** The layout a link names (`#layout=id`), null when it is no such link, '' when it is a broken one. */
export function layoutOfHash(hash: string): string | null {
  const m = /^#layout=([^&]+)$/.exec(hash);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return '';
  }
}
