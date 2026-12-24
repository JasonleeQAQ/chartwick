import { formatPrice, formatVolume, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { showPrice } from '../../panels/details/price';
import { gradeOf } from '../../panels/details/rating';
import { feed } from './feed';
import './messages';
import type { Cell, Unit } from './model';

const small = (v: number): string => formatPrice(v, Math.abs(v) >= 1 || v === 0 ? 2 : 4);

/** What a cell shows; "…" is not known yet, "—" is that there is none. */
export function cellText({ v, currency, guess, turned }: Cell, unit: Unit, o: { id?: string; decimals?: number | null; signed?: boolean } = {}): string {
  if (v === undefined) return '…';
  if (v === null || (typeof v === 'number' && !Number.isFinite(v))) return '—';
  if (typeof v === 'string') return guess ? `≈ ${v}` : v;
  const plus = o.signed && v > 0 ? '+' : '';
  // Dollars are what one expects; everything else is told.
  const of = currency && currency !== 'USD' ? ` ${currency}` : '';
  switch (unit) {
    case 'price':
      // A change is written as finely as the price it belongs to.
      return `${plus}${(o.id === 'last' || o.id === 'chg') && !turned ? showPrice(v, o.decimals) : small(v)}${of}`;
    case 'money':
      return `${formatVolume(v)}${of}`;
    case 'count':
      return formatVolume(v);
    case 'percent':
      return `${plus}${v.toFixed(Math.abs(v) >= 1000 ? 0 : 2)}%`;
    case 'grade':
      return t(`det.grade.${gradeOf(v)}`);
    default:
      return v.toFixed(2);
  }
}

export const codeOf = shortSymbol;

/** For the line of the page: what is missing, or stands there from before, and why */
export const refusedText = (): string => {
  const n = feed.refused;
  return n > 0 ? t(n === 1 ? 'wt.refused.one' : 'wt.refused', { n }) : '';
};
