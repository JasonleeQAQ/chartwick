import type {
  AreaData,
  HistogramData,
  LineData,
  UTCTimestamp,
  WhitespaceData,
} from 'lightweight-charts';
import type { StrategyReport } from '../features/strategy/types';
import type {
  ColorRuns,
  IndicatorRunResult,
  PlotResult,
  WSIndicatorUpdateMsg,
} from '../net/types';

export type SeriesPoint =
  | LineData<UTCTimestamp>
  | AreaData<UTCTimestamp>
  | HistogramData<UTCTimestamp>
  | WhitespaceData<UTCTimestamp>;

/** Where display bars are, and which source bar gives each its indicator value. */
export interface Placement {
  readonly length: number;
  /** Axis time of display bar i, or of a position after the last bar */
  axis(i: number): number;
  /** Source time whose value display bar i shows */
  source(i: number): number;
}

/**
 * Series data of one plot for the display bars from `from` on. Gaps (null, or a colour
 * of null) become whitespace, per-bar colours are attached, and a plot offset moves
 * values by whole bars, also into the space after the last bar.
 */
export function plotPoints(
  times: readonly number[],
  plot: PlotResult,
  histogram: boolean,
  place: Placement,
  from = 0,
): SeriesPoint[] {
  const out: SeriesPoint[] = [];
  const n = Math.min(times.length, plot.values.length);
  const offset = plot.offset ?? 0;
  const end = place.length + Math.max(0, offset);
  if (n === 0 || place.length === 0) return out;
  // Values are counted from the last display bar, whose source index is found once and then walked back or forth.
  let k = sourceIndex(times, place.source(Math.min(from, place.length - 1)));
  for (let i = from; i < end; i++) {
    let v: number;
    if (i < place.length) {
      const t = place.source(i);
      while (k + 1 < times.length && times[k + 1] <= t) k++;
      // Older than the first value, or a live bar whose value has not arrived yet.
      if (k < 0 || times[k] !== t) continue;
      v = k - offset;
    } else {
      v = k + (i - place.length + 1) - offset;
    }
    const time = place.axis(i) as UTCTimestamp;
    const value = v >= 0 && v < n ? plot.values[v] : null;
    const color = plot.colors?.[v];
    if (value === null || value === undefined || !Number.isFinite(value) || (plot.colors && color === null)) {
      out.push({ time });
    } else if (color || (histogram && plot.color)) {
      out.push({ time, value, color: color || plot.color });
    } else {
      out.push({ time, value });
    }
  }
  return out;
}

/** Index of the last time at or before t, -1 when all are later. */
export function sourceIndex(times: readonly number[], t: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

type Whole = 'hlines' | 'shapes' | 'lines' | 'labels' | 'boxes' | 'tables' | 'linefills' | 'polylines';
const WHOLE: readonly Whole[] = ['hlines', 'shapes', 'lines', 'labels', 'boxes', 'tables', 'linefills', 'polylines'];

/** Puts the bars of a live update on what is there: see "Applying an indicator_update" in docs/API.md. */
export function mergeIndicatorUpdate(prev: IndicatorRunResult, msg: WSIndicatorUpdateMsg): IndicatorRunResult {
  const next: IndicatorRunResult = { ...prev, lower: msg.lower ?? prev.lower };
  if (msg.delta && msg.t.length === 0) return prev;
  const same = new Set(msg.same);
  const whole = <K extends Whole>(k: K): void => {
    if (!same.has(k)) next[k] = msg[k] as IndicatorRunResult[K];
  };
  WHOLE.forEach(whole);
  if (!msg.delta) {
    const { plots, fills, candles, bgcolors, barcolors, logs, alertEvents } = msg;
    return { ...next, t: msg.t.slice(), plots, fills, candles, bgcolors, barcolors, logs, alertEvents, strategy: msg.strategy };
  }
  const from = msg.t[0];
  const cut = sourceIndex(prev.t, from - 1) + 1;
  next.t = prev.t.slice(0, cut).concat(msg.t);
  next.plots = perItem(prev.plots, msg.plots, (p, d) => ({
    ...p,
    values: p.values.slice(0, cut).concat(d.values),
    colors: joinColors(p.colors, p.color, d.colors, d.color, cut, msg.t.length),
  }));
  next.fills = prev.fills && perItem(prev.fills, msg.fills, (f, d) => ({
    ...f,
    colors: joinColors(f.colors, f.color, d.colors, d.color, cut, msg.t.length),
    topColors: joinColors(f.topColors, f.topColor, d.topColors, d.topColor, cut, msg.t.length),
    bottomColors: joinColors(f.bottomColors, f.bottomColor, d.bottomColors, d.bottomColor, cut, msg.t.length),
    topValues: joinValues(f.topValues, d.topValues, cut),
    bottomValues: joinValues(f.bottomValues, d.bottomValues, cut),
  }));
  next.candles = prev.candles && perItem(prev.candles, msg.candles, (c, d) => ({
    ...c,
    o: c.o.slice(0, cut).concat(d.o),
    h: c.h.slice(0, cut).concat(d.h),
    l: c.l.slice(0, cut).concat(d.l),
    c: c.c.slice(0, cut).concat(d.c),
    colors: joinColors(c.colors, c.color, d.colors, d.color, cut, msg.t.length),
    wickColors: joinColors(c.wickColors, c.wickColor, d.wickColors, d.wickColor, cut, msg.t.length),
    borderColors: joinColors(c.borderColors, c.borderColor, d.borderColors, d.borderColor, cut, msg.t.length),
  }));
  const kept = cut > 0 ? prev.t[cut - 1] : -Infinity;
  next.bgcolors = joinRuns(prev.bgcolors, msg.bgcolors, from, kept);
  next.barcolors = joinRuns(prev.barcolors, msg.barcolors, from, kept);
  next.strategy = mergeStrategy(prev.strategy, msg.strategy, from);
  next.logs = [...(prev.logs ?? []).filter((x) => x.t < from), ...(msg.logs ?? [])];
  next.alertEvents = [...(prev.alertEvents ?? []).filter((x) => x.t < from), ...(msg.alertEvents ?? [])];
  return next;
}

const perItem = <T>(old: readonly T[], add: readonly T[] | undefined, join: (a: T, b: T) => T): T[] =>
  old.map((x, i) => (add?.[i] ? join(x, add[i]) : x));

type Colors = Array<string | null>;

/** Colours by bar; one colour for all stays that until a second one comes. */
function joinColors(old: Colors | undefined, one: string | undefined, add: Colors | undefined, addOne: string | undefined, cut: number, n: number): Colors | undefined {
  if (!old && !add) return undefined;
  const before = old ? old.slice(0, cut) : new Array<string | null>(cut).fill(one ?? null);
  return before.concat(add ?? new Array<string | null>(n).fill(addOne ?? one ?? null));
}

const joinValues = (old: Array<number | null> | undefined, add: Array<number | null> | undefined, cut: number) =>
  old || add ? (old ?? []).slice(0, cut).concat(add ?? []) : undefined;

function joinRuns(old: ColorRuns[] | undefined, add: ColorRuns[] | undefined, from: number, kept: number): ColorRuns[] | undefined {
  if (!old && !add) return undefined;
  const byIndex = new Map((old ?? []).map((x) => [x.index ?? 0, x]));
  for (const a of add ?? []) if (!byIndex.has(a.index ?? 0)) byIndex.set(a.index ?? 0, { ...a, runs: [] });
  return Array.from(byIndex.values()).map((x) => {
    const runs = x.runs.filter((r) => r.t1 < from).map((r) => (r.t2 >= from ? { ...r, t2: kept } : r));
    return { ...x, runs: runs.concat(add?.find((a) => (a.index ?? 0) === (x.index ?? 0))?.runs ?? []) };
  });
}

/** The orders of a delta follow those before its first bar; the rest of it is whole. */
function mergeStrategy(prev: StrategyReport | undefined, next: StrategyReport | undefined, from: number): StrategyReport | undefined {
  if (!prev || !next) return next ?? prev;
  const orders = prev.orders.filter((o) => o.t < from);
  return { ...next, orders: next.orders.length > 0 || orders.length < prev.orders.length ? orders.concat(next.orders) : prev.orders };
}

export interface PlotValue {
  title: string;
  value: number | null;
  color: string;
  precision?: number;
  format?: string;
}

/** Values of the status line at a source time (null: the latest); empty when there is no such bar. */
export function plotValues(res: IndicatorRunResult, time: number | null, where: 'noStatus' | 'noData' = 'noStatus'): PlotValue[] {
  const n = res.t.length;
  const at = time === null ? n - 1 : sourceIndex(res.t, time);
  if (at < 0 || (time !== null && res.t[at] !== time)) return [];
  const plots = res.plots
    .filter((p) => !p[where])
    .map((p) => {
      const i = at - (p.offset ?? 0);
      const color = p.colors?.[i] || p.color || '#787b86';
      return { title: p.title, value: p.values[i] ?? null, color, precision: p.precision, format: p.format };
    });
  const candles = (res.candles ?? [])
    .filter((c) => !c[where])
    .flatMap((c) => {
      const i = at - (c.offset ?? 0);
      const color = c.colors?.[i] || c.color || '#787b86';
      return [c.o, c.h, c.l, c.c].map((x, k) => ({ title: `${c.title} ${'OHLC'[k]}`.trim(), value: x[i] ?? null, color }));
    });
  return [...plots, ...candles];
}
