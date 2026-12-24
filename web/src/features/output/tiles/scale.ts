import type { TileChart, TilePlot } from '../../../net/types';

/** A part of the x axis in positions; the values stand at 0, 1, 2 … */
export interface Span {
  from: number;
  to: number;
}

export interface Range {
  lo: number;
  hi: number;
}

export const whole = (n: number): Span => ({ from: -0.5, to: Math.max(1, n) - 0.5 });

/** A span within the values there are, and of three of them at least */
export function within(s: Span, n: number): Span {
  const all = whole(n);
  const wide = Math.min(all.to - all.from, Math.max(3, s.to - s.from));
  const from = Math.min(Math.max(all.from, s.from), all.to - wide);
  return { from, to: from + wide };
}

export const isWhole = (s: Span, n: number): boolean => s.to - s.from >= Math.max(1, n) - 0.001;

/** `by` below 1 shows less, and more closely; what is at the position `at` stays where it is. */
export const zoomed = (s: Span, by: number, at: number, n: number): Span => within({ from: at - (at - s.from) * by, to: at + (s.to - at) * by }, n);

/** Where columns and areas stand on; null for an area down to the edge */
export const baseOf = (p: TilePlot): number | null => (p.style === 'columns' ? (p.histbase ?? 0) : p.style === 'area' ? (p.histbase ?? null) : null);

/** The values within a span, with some room above and below them */
export function rangeOf(c: TileChart, s: Span): Range {
  let [lo, hi] = [Infinity, -Infinity];
  const take = (v: number): void => {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  };
  // A line goes on to the next value outside, so that one counts too.
  const [from, to] = [Math.max(0, Math.floor(s.from)), Math.ceil(s.to)];
  for (const p of c.plots) {
    let any = false;
    for (let i = from; i <= to && i < p.y.length; i++) {
      const v = p.y[i];
      if (typeof v !== 'number') continue;
      any = true;
      take(v);
    }
    const base = baseOf(p);
    if (any && base !== null) take(base);
  }
  if (lo > hi) return { lo: 0, hi: 1 };
  if (lo === hi) {
    const half = Math.abs(lo) * 0.05 || 1;
    return { lo: lo - half, hi: hi + half };
  }
  const room = (hi - lo) * 0.06;
  return { lo: lo - room, hi: hi + room };
}

/** Positions that get a label, `apart` or more of them from one to the next. They keep their places when the span moves. */
export function labelsAt(s: Span, n: number, apart: number): number[] {
  const ten = 10 ** Math.floor(Math.log10(Math.max(1, apart)));
  const step = Math.max(1, Math.ceil(([1, 2, 5, 10].find((k) => k * ten >= apart) ?? 10) * ten));
  const out: number[] = [];
  for (let i = Math.max(0, Math.ceil(s.from / step) * step); i <= s.to && i < n; i += step) out.push(i);
  return out;
}
