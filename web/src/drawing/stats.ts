import { formatVolume } from '../core/format';
import { t } from '../core/i18n';
import { barsBetween, type GeoCtx } from './context';
import type { Anchor } from './model';

/** 93,600 → '1d 2h' */
export function duration(sec: number): string {
  let rest = Math.abs(Math.round(sec));
  const parts: string[] = [];
  for (const [size, unit] of [
    [86_400, 'dr.unit.d'],
    [3600, 'dr.unit.h'],
    [60, 'dr.unit.m'],
    [1, 'dr.unit.s'],
  ] as const) {
    const n = Math.floor(rest / size);
    rest -= n * size;
    if (n > 0) parts.push(t(unit, { n }));
    if (parts.length === 2) break;
  }
  return `${sec < 0 ? '−' : ''}${parts.join(' ') || t('dr.unit.s', { n: 0 })}`;
}

const signed = (s: string, v: number): string => (v < 0 ? `−${s}` : s);

export interface Span {
  /** Price difference, fraction of the first price, and in ticks */
  dp: number;
  pct: number;
  ticks: number;
  bars: number;
  sec: number;
  volume: number;
}

export function spanOf(a: Anchor, b: Anchor, ctx: GeoCtx): Span {
  const dp = b.p - a.p;
  const { from, to } = barsBetween(ctx, a.t, b.t);
  let volume = 0;
  for (let i = from; i <= to; i++) volume += ctx.bars[i].volume;
  return {
    dp,
    pct: a.p === 0 ? NaN : dp / Math.abs(a.p),
    ticks: ctx.tick > 0 ? Math.round(dp / ctx.tick) : 0,
    bars: ctx.index(b.t) - ctx.index(a.t),
    sec: b.t - a.t,
    volume,
  };
}

export const percent = (v: number, digits = 2): string => (Number.isFinite(v) ? `${signed((Math.abs(v) * 100).toFixed(digits), v)}%` : '—');
export const priceText = (s: Span, ctx: GeoCtx): string => signed(ctx.price(Math.abs(s.dp)), s.dp);
export const tickText = (s: Span): string => signed(String(Math.abs(s.ticks)), s.ticks);
/** '3.20 (1.55%) 320' */
export const priceLine = (s: Span, ctx: GeoCtx): string => `${priceText(s, ctx)} (${percent(s.pct)}) ${tickText(s)}`;
export const barsText = (n: number): string => t(Math.abs(n) === 1 ? 'dr.bar' : 'dr.bars', { n: signed(String(Math.abs(n)), n) });
export const timeLine = (s: Span): string => `${barsText(s.bars)}, ${duration(s.sec)}`;
export const volumeLine = (s: Span): string => t('dr.vol', { v: formatVolume(s.volume) });
