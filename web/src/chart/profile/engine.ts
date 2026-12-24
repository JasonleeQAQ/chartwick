/**
 * Volume by price. Distribution after OpenBar's vpvr.go (MIT).
 *
 * Choices: a bar's volume is spread evenly over its own low–high, so the shorter the bars the
 * better; `buy` says how much of it was bought where the source knows, otherwise all of it is
 * up volume when the bar closed at or above its open and down volume when below. The point of
 * control is the fullest row, among equals the one nearest to the middle. The value area grows
 * from it row by row towards the fuller neighbour until it holds the wanted share; equal
 * neighbours: the nearer to the point of control, then the upper.
 */
import { round } from './step';
export { niceStep } from './step';

export interface ProfileBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Part of the volume that was bought, where the source tells */
  buy?: number;
}

export interface ProfileOptions {
  /** Rows between the lowest and highest price; default 24 */
  rows?: number;
  /** Price per row instead: rows then begin at whole multiples of it */
  rowSize?: number;
  /** Per cent of the volume inside the value area; default 70 */
  valueArea?: number;
}

export interface ProfileRow {
  low: number;
  high: number;
  up: number;
  down: number;
}

export interface Profile {
  rows: ProfileRow[];
  low: number;
  high: number;
  step: number;
  up: number;
  down: number;
  total: number;
  /** Volume of the fullest row */
  max: number;
  /** Index of the point of control */
  pocRow: number;
  valRow: number;
  vahRow: number;
  /** Middle of the fullest row */
  poc: number;
  vah: number;
  val: number;
  /** Times of the first and last bar */
  from: number;
  to: number;
}

export interface DevelopingPoint {
  time: number;
  poc: number;
  vah: number;
  val: number;
}

/** More rows than this are of no use on any screen; larger rows are taken instead. */
export const MOST_ROWS = 1000;

export interface Grid {
  low: number;
  step: number;
  count: number;
}

/** Rows for prices from low to high, or null when there is no range at all. */
export function gridOf(low: number, high: number, o: ProfileOptions): Grid | null {
  if (!Number.isFinite(low) || !Number.isFinite(high) || high < low) return null;
  if (o.rowSize && o.rowSize > 0) {
    const step = o.rowSize * Math.max(1, Math.ceil((high - low) / o.rowSize / MOST_ROWS));
    const first = Math.floor(low / step + 1e-9);
    return { low: round(first * step), step, count: Math.max(1, Math.ceil(high / step - 1e-9) - first) };
  }
  const count = Math.max(1, Math.min(MOST_ROWS, Math.round(o.rows ?? 24)));
  // A single price still gets one row to stand in.
  if (high === low) return { low, step: Math.max(Math.abs(low) * 1e-6, 1e-9), count: 1 };
  return { low, step: (high - low) / count, count };
}

export function priceRange(bars: readonly ProfileBar[]): { low: number; high: number } {
  let low = Infinity;
  let high = -Infinity;
  for (const b of bars) {
    if (b.low < low) low = b.low;
    if (b.high > high) high = b.high;
  }
  return { low, high };
}

/** Fullest row; among equals the nearest to the middle, then the upper. */
export function fullestRow(v: ArrayLike<number>): number {
  const mid = (v.length - 1) / 2;
  let best = 0;
  for (let i = 1; i < v.length; i++) {
    if (v[i] > v[best] || (v[i] === v[best] && Math.abs(i - mid) <= Math.abs(best - mid))) best = i;
  }
  return best;
}

/** First and last row of the value area. */
export function valueArea(v: ArrayLike<number>, poc: number, total: number, percent: number): [number, number] {
  const want = (total * Math.max(0, Math.min(100, percent))) / 100;
  let lo = poc;
  let hi = poc;
  let sum = v[poc] ?? 0;
  while (sum < want - total * 1e-12 && (lo > 0 || hi < v.length - 1)) {
    const above = hi < v.length - 1 ? v[hi + 1] : -1;
    const below = lo > 0 ? v[lo - 1] : -1;
    if (above > below || (above === below && hi - poc <= poc - lo)) {
      hi++;
      sum += above;
    } else {
      lo--;
      sum += below;
    }
  }
  return [lo, hi];
}

/** Rows that fill up bar by bar. */
export class Accumulator {
  readonly up: Float64Array;
  readonly down: Float64Array;
  readonly sum: Float64Array;
  total = 0;

  constructor(readonly grid: Grid) {
    this.up = new Float64Array(grid.count);
    this.down = new Float64Array(grid.count);
    this.sum = new Float64Array(grid.count);
  }

  /** `up`: what all of it counts as where the source does not tell what was bought. */
  add(b: ProfileBar, up = b.close >= b.open): void {
    if (!(b.volume > 0)) return;
    const { low, step, count } = this.grid;
    const buy = b.buy === undefined ? (up ? 1 : 0) : Math.max(0, Math.min(1, b.buy / b.volume));
    const put = (i: number, v: number): void => {
      this.up[i] += v * buy;
      this.down[i] += v * (1 - buy);
      this.sum[i] += v;
    };
    this.total += b.volume;
    const clamp = (i: number): number => Math.max(0, Math.min(count - 1, i));
    const first = clamp(Math.floor((b.low - low) / step + 1e-9));
    // A price on the border between two rows belongs to the upper, unless the bar comes from below.
    const last = Math.max(first, clamp(Math.ceil((b.high - low) / step - 1e-9) - 1));
    if (first === last) return put(first, b.volume);
    const per = b.volume / (b.high - b.low);
    let rest = b.volume;
    for (let i = first; i < last; i++) {
      const from = i === first ? b.low : low + i * step;
      const v = Math.min(rest, (low + (i + 1) * step - from) * per);
      put(i, v);
      rest -= v;
    }
    put(last, rest);
  }

  finish(percent: number, from: number, to: number): Profile {
    const { low, step, count } = this.grid;
    const poc = fullestRow(this.sum);
    const [lo, hi] = valueArea(this.sum, poc, this.total, percent);
    const edge = (i: number): number => round(low + i * step);
    const rows: ProfileRow[] = [];
    let up = 0;
    for (let i = 0; i < count; i++) {
      rows.push({ low: edge(i), high: edge(i + 1), up: this.up[i], down: this.down[i] });
      up += this.up[i];
    }
    return {
      rows,
      low: edge(0),
      high: edge(count),
      step,
      up,
      down: this.total - up,
      total: this.total,
      max: this.sum[poc],
      pocRow: poc,
      valRow: lo,
      vahRow: hi,
      poc: round(low + (poc + 0.5) * step),
      vah: edge(hi + 1),
      val: edge(lo),
      from,
      to,
    };
  }
}

/** Null when there are no bars or none of them has volume. */
export function computeProfile(bars: readonly ProfileBar[], o: ProfileOptions = {}): Profile | null {
  if (bars.length === 0) return null;
  const { low, high } = priceRange(bars);
  const grid = gridOf(low, high, o);
  if (!grid) return null;
  const acc = new Accumulator(grid);
  for (const b of bars) acc.add(b);
  return acc.total > 0 ? acc.finish(o.valueArea ?? 70, bars[0].time, bars[bars.length - 1].time) : null;
}

/**
 * Point of control and value area as they were after each step, on the rows of the finished
 * profile. `every`: seconds per step (the chart's interval); the last value of a step counts.
 */
export function developing(bars: readonly ProfileBar[], o: ProfileOptions = {}, every = 0): DevelopingPoint[] {
  const { low, high } = priceRange(bars);
  const grid = bars.length > 0 ? gridOf(low, high, o) : null;
  if (!grid) return [];
  const acc = new Accumulator(grid);
  const out: DevelopingPoint[] = [];
  const price = (i: number): number => round(grid.low + i * grid.step);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    acc.add(b);
    const next = bars[i + 1];
    if (every > 0 && next && Math.floor(next.time / every) === Math.floor(b.time / every)) continue;
    if (acc.total === 0) continue;
    const poc = fullestRow(acc.sum);
    const [lo, hi] = valueArea(acc.sum, poc, acc.total, o.valueArea ?? 70);
    out.push({ time: b.time, poc: price(poc + 0.5), vah: price(hi + 1), val: price(lo) });
  }
  return out;
}
