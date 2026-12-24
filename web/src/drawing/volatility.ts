import { pastVol } from '../features/options/model';
import { lacking, type GeoCtx } from './context';
import { marketOf, type TradingDays } from './trading-days';

/** The volatility a drawing reckons with, and where it is from */
export interface Vol {
  /** A year, 0.2 for 20 % */
  value: number;
  from: 'typed' | 'realised';
  /** Changes it was taken over */
  bars: number;
}

export const daysOf = (ctx: GeoCtx): TradingDays => (ctx.market ?? marketOf(null)).days;

/**
 * Trading days from one start of a bar to another. Beyond the last bar daily steps have 24 hours each, so after a change
 * of the clocks they begin an hour beside the opening: there whole days count.
 */
export function daysBetween(ctx: GeoCtx, from: number, to: number): number {
  const n = ctx.bars.length;
  const days = daysOf(ctx);
  return ctx.timeAt(n) - ctx.timeAt(n - 1) >= 86_000 ? days.whole(from, to) : days.between(from, to);
}

const LATELY = 300;
/** Trading days of a bar, of those before (and with) a bar */
export function daysPerBar(ctx: GeoCtx, upTo = ctx.bars.length - 1): number {
  const last = Math.min(upTo, ctx.bars.length - 1);
  const first = Math.max(0, last - LATELY);
  if (last <= first) return 1;
  const days = daysBetween(ctx, ctx.timeAt(first), ctx.timeAt(last)) / (last - first);
  return days > 0 ? days : 1;
}

/** Of the closes of the last `n` changes up to a bar, a year; null when there are too few. */
export function realised(ctx: GeoCtx, at: number, n: number): Vol | null {
  const last = Math.min(at, ctx.bars.length - 1);
  if (last < n) lacking(ctx, ctx.timeAt(last - n));
  if (last < 1) return null;
  const closes = ctx.bars.slice(Math.max(0, last - n), last + 1).map((b) => b.close);
  const value = pastVol(closes, n, daysOf(ctx).aYear / daysPerBar(ctx, last));
  return value !== null && value > 0 ? { value, from: 'realised', bars: closes.length - 1 } : null;
}

/** In percent, as it was typed; anything else is none. */
export const typedVol = (raw: unknown): number | undefined => (typeof raw === 'number' && raw > 0 && raw <= 1000 ? raw : undefined);

export const volAt = (ctx: GeoCtx, at: number, n: number, typed: number | undefined): Vol | null =>
  typed === undefined ? realised(ctx, at, n) : { value: typed / 100, from: 'typed', bars: 0 };

export const volText = (v: number): string => `${(v * 100).toFixed(v < 0.1 ? 2 : 1)}%`;

/** Index of the bar a new drawing ends at: some time ahead, but not beyond what can be seen. */
export function aheadOf(ctx: GeoCtx, t: number, seconds: number): number {
  const from = ctx.index(t);
  const room = Math.floor((ctx.w - ctx.x(t) - 70) / ctx.spacing);
  return from + Math.max(1, Math.min(ctx.index(t + seconds) - from, Math.max(5, room)));
}
