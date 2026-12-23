import { formatPrice, formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import { peHint } from '../../panels/details/ratio';
import { NUMBERS, type ColumnId, isNumber, type NumberId } from './model';
import { industryName } from './industries';
import { mt } from './market';
import { candleNames, gradeName } from './technical-view';
import { gradeOf, isTechnical } from './technical';
import type { StockRow } from './types';

const DASH = '—';

/** 'AAPL', 'BTC' */
export const rowCode = (r: Pick<StockRow, 'symbol' | 'code'>): string => r.code ?? r.symbol.replace('US:', '');

/** A coin's price can be millionths of a dollar: four digits of it are shown. */
const priceText = (v: number): string => (v > 0 && v < 0.001 ? v.toFixed(Math.min(14, 3 - Math.floor(Math.log10(v)))) : formatPrice(v));

export function numberText(id: NumberId, v: number | undefined): string {
  if (v === undefined) return DASH;
  switch (NUMBERS[id]) {
    case 'price':
      return id === 'chg' && v > 0 ? `+${formatPrice(v, 2)}` : (id === 'chg' ? formatPrice(v, 2) : priceText(v));
    case 'percent':
      return `${v > 0 && id !== 'range' ? '+' : ''}${v.toFixed(2)}%`;
    case 'count':
    case 'money':
      return formatVolume(v);
    case 'ratio':
      return v.toFixed(2);
    case 'signed':
      return `${v > 0 ? '+' : ''}${formatPrice(v, 2)}`;
    case 'span':
      return `${v.toFixed(2)}%`;
    case 'place':
      return String(v);
    case 'days':
      return t('mkt.days', { n: v });
    case 'rating':
      return gradeName(v);
    case 'candles':
      return candleNames(v) || DASH;
  }
}

export const sectorName = (id: string | undefined): string => t(`mkt.sector.${id ?? 'other'}`);

export function cellText(id: ColumnId, r: StockRow): string {
  if (isNumber(id)) return numberText(id, r[id]);
  return id === 'sector' ? sectorName(r.sector) : industryName(r.industry) || DASH;
}

/** What is to be said of a number that is not borne out, or why it is missing */
export function doubtOf(id: ColumnId, r: StockRow): string | undefined {
  if (id === 'pe' && (r.peFrom || r.peWhy)) return peHint(r);
  return id === 'cap' && r.capFrom ? mt(`mkt.cap.${r.capFrom}`) : undefined;
}

/** Numbers that say up or down */
export function isSigned(id: ColumnId, v?: number): boolean {
  if (id === 'pct' || id === 'chg' || id === 'gap' || id === 'pct1h' || id === 'pct7d' || id === 'pct30d' || id === 'pct1y') return true;
  if (!isTechnical(id)) return false;
  const kind = NUMBERS[id];
  return kind === 'percent' || kind === 'signed' || (kind === 'rating' && v !== undefined && gradeOf(v) !== 'neutral');
}

/** A minute's age and more in words: '3 min ago' */
export function ageText(seconds: number, now = Date.now()): string {
  const min = Math.floor((now / 1000 - seconds) / 60);
  if (min < 1) return t('mkt.age.now');
  if (min < 60) return t('mkt.age.min', { n: min });
  if (min < 48 * 60) return t('mkt.age.hours', { n: Math.floor(min / 60) });
  return t('mkt.age.days', { n: Math.floor(min / 1440) });
}
