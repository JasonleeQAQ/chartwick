import { orderPrice } from './math';
import type { PaperAccount, PaperOrder } from './types';

export const GREEN = '#089981';
export const RED = '#f23645';
export const BLUE = '#2962ff';

/** What a line stands for. */
export interface LineItem {
  key: string;
  kind: 'position' | 'order' | 'level';
  price: number;
  color: string;
  /** Working order it is of; a level is one of an entry that has not filled yet */
  order?: PaperOrder;
  field?: 'limit' | 'stop' | 'tp' | 'sl';
  level?: number;
  symbol: string;
}

/** All lines of an account on a symbol. */
export function lineItems(a: PaperAccount, symbol: string, show: { orders: boolean; positions: boolean }): LineItem[] {
  const out: LineItem[] = [];
  const p = a.positions[symbol];
  if (p && show.positions) out.push({ key: 'position', kind: 'position', price: p.avg, color: p.qty > 0 ? BLUE : RED, symbol });
  if (!show.orders) return out;
  for (const o of a.orders) {
    if (o.symbol !== symbol) continue;
    const price = orderPrice(o);
    const color = o.role === 'tp' ? GREEN : o.role === 'sl' ? RED : o.side === 'buy' ? BLUE : RED;
    if (price) out.push({ key: o.id, kind: 'order', price, color, order: o, field: o.type === 'limit' || o.triggered ? 'limit' : 'stop', symbol });
    if (o.type === 'stop_limit' && !o.triggered && o.limit) out.push({ key: `${o.id}:limit`, kind: 'order', price: o.limit, color, order: o, field: 'limit', symbol });
    (o.levels ?? []).forEach((l, i) => {
      for (const k of ['tp', 'sl'] as const) {
        const at = l[k];
        if (at) out.push({ key: `${o.id}:${k}${i}`, kind: 'level', price: at, color: k === 'tp' ? GREEN : RED, order: o, field: k, level: i, symbol });
      }
    });
  }
  return out;
}

/** Where the labels may stand on their lines */
export const ALIGN = ['left', 'center', 'right'] as const;

/** What menus and commands get about a line. */
export interface PaperLineData {
  account: string;
  symbol: string;
  order?: string;
  field?: 'limit' | 'stop' | 'tp' | 'sl';
  level?: number;
  kind?: LineItem['kind'];
}

/**
 * Middles of the labels of lines at `ys`, from top to bottom; null where the line is not to be seen.
 * A label stays inside the pane as a whole, and with a `gap` they keep off each other.
 */
export function labelPlaces(ys: ReadonlyArray<number | null>, height: number, size: number, gap: number | null): Array<number | null> {
  const top = size / 2;
  const bottom = Math.max(top, height - size / 2);
  const out = ys.map((y) => (y === null || y < 0 || y > height ? null : Math.min(bottom, Math.max(top, y))));
  if (gap === null) return out;
  const shown = out.flatMap((y, i) => (y === null ? [] : [i]));
  let edge = -Infinity;
  for (const i of shown) edge = out[i] = Math.max(out[i] ?? 0, edge + size + gap);
  // Those that went out at the bottom push the others up again.
  edge = bottom;
  for (const i of shown.reverse()) {
    out[i] = Math.min(out[i] ?? 0, edge);
    edge = (out[i] ?? 0) - size - gap;
  }
  return out;
}

/**
 * The same middles, but clear of what lies over the chart: a label that `blocks` (from, to) cover goes below them, and
 * those after it make room. Where there is none below, a label stays where it was.
 */
export function clearOf(ys: ReadonlyArray<number | null>, height: number, size: number, blocks: ReadonlyArray<readonly [number, number]>): Array<number | null> {
  const sorted = [...blocks].sort((a, b) => a[0] - b[0]);
  const half = size / 2;
  /** Below the last one that was moved */
  let edge = -Infinity;
  return ys.map((y) => {
    if (y === null) return null;
    let at = Math.max(y, edge + half);
    for (const [from, to] of sorted) if (at + half > from && at - half < to) at = to + 1 + half;
    if (at === y || at + half > height) return y;
    edge = at + half + 1;
    return at;
  });
}
