import { formatPrice, guessDecimals, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { DASH, money, percent, plain } from '../strategy/format';
import './page-messages';
import type { Problem, Tx } from './types';

/** A fraction as percent */
export const part = (v: number | null | undefined, signed = true): string => (v === null || v === undefined ? DASH : percent(v * 100, signed));
export const priceText = (v: number | null | undefined): string => (v === null || v === undefined || !Number.isFinite(v) ? DASH : formatPrice(v, Math.max(2, guessDecimals(v))));
/** A stored number with commas, every digit of it */
export function exact(v: string | undefined): string {
  if (!v) return DASH;
  const [a, b] = v.split('.');
  return a.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (b ? `.${b}` : '');
}
/** A stored price or amount: every digit of it, and two after the point at least, so that a column of them lines up */
export function priceExact(v: string | undefined): string {
  if (!v) return DASH;
  const [a, b = ''] = v.split('.');
  return exact(`${a}.${b.padEnd(2, '0')}`);
}
export const typeText = (type: string): string => t(`pf.type.${type}`);

/** One transaction in words: 'Buy 10 AAPL at 172.35' */
export function txText(x: Tx): string {
  const symbol = x.symbol ? shortSymbol(x.symbol) : '';
  if (x.type === 'split') return `${typeText(x.type)} ${symbol} ${x.ratio}`;
  if (x.qty) return t('pf.tx.trade', { type: typeText(x.type), qty: exact(x.qty), symbol, price: priceExact(x.price) });
  return [typeText(x.type), symbol, priceExact(x.amount), x.currency].filter(Boolean).join(' ');
}

export const problemText = (p: Problem): string => t(`pf.problem.${p.code}`, { held: exact(p.held), close: p.close ?? '' });

/** What is said of an amount in the currency of the portfolio */
export const amount = (v: number | null | undefined, currency: string, signed = false): string => (v === null || v === undefined ? DASH : `${money(v, signed)} ${currency}`);
export { plain };
