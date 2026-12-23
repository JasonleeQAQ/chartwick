/**
 * Box, brick and reversal sizes. ATR after OpenBar's charttypes.go (MIT).
 *
 * Choices: the ATR is Wilder's and leaves the newest, still open bar out. A size is chosen when
 * bars are loaded or options change, then kept, so live bars and older history never repaint
 * what is on the chart. It is rounded to whole ticks, and raised when the loaded history would
 * otherwise make more than MOST elements; the legend shows the size in use.
 */
import type { Bar } from '../../net/types';
import { clean } from './incremental';

export interface SizeOptions {
  method: 'atr' | 'fixed' | 'percent';
  /** ATR length */
  length: number;
  /** Price units, for 'fixed' */
  size: number;
  /** Per cent of the last closed price, for 'percent' */
  percent: number;
}

export const MOST = 20_000;

/** Wilder's average true range of all bars; the plain average while there are fewer than n. */
export function wilderAtr(bars: readonly Bar[], n: number, count = bars.length): number {
  let sum = 0;
  let atr = 0;
  for (let i = 0; i < count; i++) {
    const b = bars[i];
    const prev = i > 0 ? bars[i - 1].close : b.open;
    const tr = Math.max(b.high, prev) - Math.min(b.low, prev);
    if (i < n) {
      sum += tr;
      atr = sum / (i + 1);
    } else atr = (atr * (n - 1) + tr) / n;
  }
  return atr;
}

/** `travel`: how far price moved in all, which bounds the number of elements. */
export function chooseSize(o: SizeOptions, src: readonly Bar[], tick: number, travel: number): number {
  const closed = Math.max(1, src.length - 1);
  const price = Math.abs(src[closed - 1].close);
  const raw =
    o.method === 'fixed'
      ? Number(o.size)
      : o.method === 'percent'
        ? (price * Number(o.percent)) / 100
        : wilderAtr(src, Math.max(1, Math.round(o.length)), closed);
  const least = Math.max(tick, travel / MOST);
  const ticks = Math.round((Number.isFinite(raw) ? raw : 0) / tick);
  return clean(Math.max(1, ticks, Math.ceil(least / tick - 1e-9)) * tick);
}

export function closeTravel(src: readonly Bar[]): number {
  let sum = 0;
  for (let i = 1; i < src.length; i++) sum += Math.abs(src[i].close - src[i - 1].close);
  return sum;
}

export function rangeTravel(src: readonly Bar[]): number {
  let sum = 0;
  for (let i = 0; i < src.length; i++) {
    const b = src[i];
    sum += 2 * (b.high - b.low) + (i > 0 ? Math.abs(b.open - src[i - 1].close) : 0);
  }
  return sum;
}
