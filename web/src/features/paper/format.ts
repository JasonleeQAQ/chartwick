import { formatPrice, formatSigned, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { clean, orderPrice, pnl } from './math';
import './messages';
import { options, type PnlUnit } from './options';
import type { Facts, Fill, PaperAccount, PaperOrder, Side } from './types';

export const accountName = (a: Pick<PaperAccount, 'name' | 'kind'>): string => a.name || t(a.kind === 'replay' ? 'paper.replayAccount' : 'paper.firstAccount');

/** 0.0033 and 1,000 as they are, without noise. */
export const formatQty = (q: number): string => clean(Math.abs(q), 6).toLocaleString('en-US', { maximumFractionDigits: 6 });

export function decimalsOf(tick: number): number {
  for (let d = 0; d < 9; d++) if (Math.abs(tick * 10 ** d - Math.round(tick * 10 ** d)) < 1e-6) return d;
  return 9;
}

export function priceText(f: Facts | undefined, p: number | undefined): string {
  if (p === undefined || !Number.isFinite(p) || p === 0) return '—';
  // A fill can lie between two ticks, e.g. an average.
  return formatPrice(p, f ? Math.max(decimalsOf(f.tick), Math.min(2, decimalsOf(f.tick) + 2)) : undefined);
}

const yen = (currency: string): number => (currency === 'JPY' || currency === 'KRW' ? 0 : 2);
export const money = (v: number, currency: string): string => `${formatPrice(clean(v, 6) || 0, yen(currency))} ${currency}`;
/** With its sign, and none on what rounds to zero */
export const signedPercent = (v: number): string => `${formatSigned(Number(v.toFixed(2)) || 0, 2)}%`;
export const signedMoney = (v: number, currency: string): string => `${formatSigned(Number(v.toFixed(yen(currency))) || 0, yen(currency))} ${currency}`;
export const tone = (v: number): string => (v > 0.004 ? 'up' : v < -0.004 ? 'down' : '');

/** A profit in the unit the user chose. */
export function pnlText(a: PaperAccount, f: Facts | undefined, qty: number, from: number, to: number, unit: PnlUnit = options.unit()): string {
  if (!f || !to) return '—';
  const up = (to - from) * Math.sign(qty);
  if (unit === 'ticks') return t('paper.nTicks', { n: formatSigned(Math.round((up / f.tick) * 10) / 10, 0) });
  if (unit === 'percent') return `${formatSigned((up / from) * 100, 2)}%`;
  return signedMoney(pnl(f, qty, from, to), a.currency);
}

export const sideText = (s: Side): string => t(`paper.${s}`);
export const typeText = (o: Pick<PaperOrder, 'type' | 'role'>): string => t(o.role ? (o.role === 'sl' && o.type === 'trailing' ? 'paper.type.trailing' : `paper.${o.role}`) : `paper.type.${o.type}`);

/** 'Buy limit 10 AAPL @ 250.00' */
export function orderText(a: PaperAccount | null, o: Pick<PaperOrder, 'type' | 'role' | 'side' | 'qty' | 'symbol' | 'limit' | 'stop' | 'triggered'>, symbol = true): string {
  const p = orderPrice(o);
  const f = a?.facts[o.symbol];
  const both = o.type === 'stop_limit' && !o.triggered && o.limit ? ` → ${priceText(f, o.limit)}` : '';
  return [sideText(o.side), typeText(o).toLowerCase(), formatQty(o.qty), symbol ? shortSymbol(o.symbol) : '', p ? `@ ${priceText(f, p)}${both}` : ''].filter(Boolean).join(' ');
}

export const positionText = (a: PaperAccount, symbol: string): string => {
  const p = a.positions[symbol];
  if (!p) return '';
  return `${t(p.qty > 0 ? 'paper.long' : 'paper.short')} ${formatQty(p.qty)} ${shortSymbol(symbol)} @ ${priceText(a.facts[symbol], p.avg)}`;
};

export const fillText = (a: PaperAccount | null, f: Fill): string => `${sideText(f.side)} ${formatQty(f.qty)} ${shortSymbol(f.symbol)} @ ${priceText(a?.facts[f.symbol], f.price)}`;

/** Why, in words; the server's reasons are keys. */
export function reasonText(reason: string | undefined): string {
  if (!reason) return '';
  const k = `paper.reason.${reason}`;
  const s = t(k);
  return s === k ? reason : s;
}

/** An error of the server: it may carry one of its reasons. */
export function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  const word = /([a-z]+(?:_[a-z]+)+)/.exec(text)?.[1];
  const known = word ? reasonText(word) : '';
  return known && known !== word ? known : text;
}
