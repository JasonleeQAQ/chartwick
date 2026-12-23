import type { ChartController } from '../../chart/controller';
import { MAIN } from '../../chart/panes';
import { formatPrice } from '../../core/format';
import { indicatorsOf } from '../../indicators/manager';
import type { AlertCondition, AlertItem } from '../../net/types';
import { isOf } from './draft';
import { isMoving, lineTitle } from './format';

/** A fixed value an alert waits for, as a line on a chart. */
export interface Level {
  alert: AlertItem;
  /** Which condition, and which of its sides, holds the value */
  at: number;
  side: 'right' | 'right2';
  value: number;
  pane: string;
  title: string;
  decimals?: number;
}

/** One that has done its work is gone from the chart; one the user paused stays, dimmed, to be resumed. */
export const shown = (a: AlertItem, onlyActive: boolean): boolean => a.enabled || (!onlyActive && a.status === 'paused');

/** A script that does not name its precision has a negative one. */
export const decimalsOf = (precision: number | undefined): number | undefined =>
  precision !== undefined && precision >= 0 ? Math.min(8, precision) : undefined;

/** Where the left side of a condition is drawn on this chart: the price in the main pane, an indicator in its own. */
function placeOf(c: ChartController, a: AlertItem, cond: AlertCondition): { pane: string; decimals?: number } | null {
  if (cond.left.type === 'price') return { pane: MAIN };
  // Another interval has other values: its line would mean nothing here.
  if (cond.left.type !== 'plot' || (cond.tf ?? a.tf) !== c.tf) return null;
  const m = indicatorsOf(c);
  const own = m?.list().find((i) => isOf(cond.left, i));
  if (!m || !own?.visible) return null;
  const pane = m.paneOf(own.key);
  return c.panes.has(pane) ? { pane, decimals: pane === MAIN ? undefined : decimalsOf(m.result(own.key)?.precision) } : null;
}

export function levelsOf(c: ChartController, list: readonly AlertItem[], onlyActive: boolean): Level[] {
  const out: Level[] = [];
  for (const alert of list) {
    if (alert.watchlist || alert.symbol !== c.symbol || !shown(alert, onlyActive)) continue;
    alert.conditions.forEach((cond, at) => {
      if (isMoving(cond.op)) return;
      for (const side of ['right', 'right2'] as const) {
        const o = cond[side];
        const place = o?.type === 'value' && o.value !== undefined ? placeOf(c, alert, cond) : null;
        if (place) out.push({ alert, at, side, value: o?.value as number, title: lineTitle(alert, cond), ...place });
      }
    });
  }
  return out;
}

/** The conditions with one value changed. */
export const withValue = (a: AlertItem, l: Pick<Level, 'at' | 'side'>, value: number): AlertCondition[] =>
  a.conditions.map((c, i) => (i === l.at ? { ...c, [l.side]: { ...c[l.side], value } } : c));

export const formatLevel = (c: ChartController, l: Pick<Level, 'pane' | 'decimals'>, v: number): string =>
  l.pane === MAIN ? c.formatPrice(v) : formatPrice(v, l.decimals);

export const roundLevel = (c: ChartController, l: Pick<Level, 'pane' | 'decimals'>, v: number): number =>
  l.pane === MAIN ? c.roundToTick(v) : Number(v.toFixed(l.decimals ?? 2));

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Placed {
  level: Level;
  y: number;
  box: Box;
}

export interface Layout {
  lines: Placed[];
  /** Levels above and below what the scale shows */
  above: Level[];
  below: Level[];
}

export const LABEL_H = 18;
/** Room for the “+” button beside the scale */
export const LABEL_RIGHT = 28;

/**
 * Puts the labels of a pane at its right edge. One that would cover another moves to its left;
 * levels outside the scale get no line and no label, they are only counted.
 */
export function layoutLevels(
  levels: readonly Level[],
  height: number,
  width: number,
  yOf: (l: Level) => number | null,
  widthOf: (l: Level) => number,
  /** Is a higher value further up? */
  upright = true,
): Layout {
  const out: Layout = { lines: [], above: [], below: [] };
  const inside: Array<{ level: Level; y: number }> = [];
  for (const level of levels) {
    const y = yOf(level);
    if (y === null) continue;
    if (y < 0) out.above.push(level);
    else if (y > height) out.below.push(level);
    else inside.push({ level, y });
  }
  inside.sort((a, b) => a.y - b.y);
  for (const { level, y } of inside) {
    const w = widthOf(level);
    const top = Math.max(1, Math.min(height - LABEL_H - 1, y - LABEL_H / 2));
    const near = out.lines.filter((p) => Math.abs(p.box.y - top) < LABEL_H);
    const left = near.reduce((x, p) => Math.min(x, p.box.x - 4), width - LABEL_RIGHT);
    // Out of room: they may cover one another, but stay on the chart.
    out.lines.push({ level, y, box: { x: Math.max(4, left - w), y: top, w, h: LABEL_H } });
  }
  // The nearest one first.
  const order = (dir: number) => (a: Level, b: Level) => (a.value - b.value) * dir;
  out.above.sort(order(upright ? 1 : -1));
  out.below.sort(order(upright ? -1 : 1));
  return out;
}
