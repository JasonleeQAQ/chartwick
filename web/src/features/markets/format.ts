import { formatPrice, formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import { peHint } from '../../panels/details/ratio';
import { amount } from './display';
import { kindOf, type ColumnId, isNumber, type NumberId } from './model';
import { countryName } from './countries';
import { ABROAD_ZH, INDUSTRIES_ZH, industryName } from './industries';
import { exText } from './fundamental-view';
import { market, mt } from './market';
import { candleNames, gradeName } from './technical-view';
import { gradeOf, isTechnical } from './technical';
import type { StockReply, StockRow } from './types';

const DASH = '—';

/** 'AAPL', 'BTC', 'BTC/USDT' */
export const rowCode = (r: Pick<StockRow, 'symbol' | 'code' | 'quote'>): string => {
  const code = r.code ?? r.symbol.replace(/^(US|HKEX|SSE|SZSE|TSE):/, '');
  return r.quote && code.endsWith(r.quote) ? `${code.slice(0, -r.quote.length)}/${r.quote}` : code;
};

/** A coin's price can be millionths of a dollar: four digits of it are shown. */
const priceText = (v: number): string => (v > 0 && v < 0.001 ? v.toFixed(Math.min(14, 3 - Math.floor(Math.log10(v)))) : formatPrice(v));

export function numberText(id: NumberId, v: number | undefined): string {
  if (v === undefined) return DASH;
  switch (kindOf(id)) {
    case 'price':
      return id === 'chg' || id === 'extChg' ? `${v > 0 ? '+' : ''}${formatPrice(v, 2)}` : priceText(v);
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
    case 'part':
      return `${v.toFixed(1)}%`;
    case 'growth':
      return `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;
    case 'date':
      return t('mkt.days', { n: v });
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

export const sectorName = (id: string | undefined): string => mt(`mkt.sector.${id ?? 'other'}`);

/** Of a sector, a kind, an industry or what pairs are priced in */
export const groupName = (g: { id: string }): string => (g.id in INDUSTRIES_ZH || g.id in ABROAD_ZH ? industryName(g.id) : market.now.quotes.includes(g.id) ? g.id : sectorName(g.id));

export function cellText(id: ColumnId, r: StockRow): string {
  if (id === 'exDays') return exText(r);
  if (isNumber(id)) return numberText(id, amount(id, r[id]));
  if (id === 'country') return countryName(r.country) || DASH;
  return id === 'sector' ? sectorName(r.sector) : industryName(r.industry) || DASH;
}

/** What is to be said of a number that is not borne out, or why it is missing */
export function doubtOf(id: ColumnId, r: StockRow): string | undefined {
  if (id === 'pe' && (r.peFrom || r.peWhy)) return peHint(r);
  return id === 'cap' && r.capFrom ? mt(`mkt.cap.${r.capFrom}`) : undefined;
}

/** Numbers that say up or down */
export function isSigned(id: ColumnId, v?: number): boolean {
  if (id === 'pct' || id === 'chg' || id === 'gap' || id === 'extChg' || id === 'extPct' || /^pct\d/.test(id) || id === 'pctYtd' || id === 'pctY') return true;
  const kind = isNumber(id) ? kindOf(id) : undefined;
  if (kind === 'growth') return true;
  if (!isTechnical(id)) return false;
  return kind === 'percent' || kind === 'signed' || (kind === 'rating' && v !== undefined && gradeOf(v) !== 'neutral');
}

/** How old the prices of a table are: by its newest trade where the source tells that, for a source may be late; else by when it was asked */
export function pricesAge(r: Pick<StockReply, 'asOf' | 'priceAt' | 'late'>, now = Date.now()): string {
  const at = r.priceAt ?? r.asOf;
  if (!at) return '';
  const age = ageText(at, now);
  return r.late ? t('mkt.late', { age, n: r.late }) : age;
}

/** A minute's age and more in words: '3 min ago' */
export function ageText(seconds: number, now = Date.now()): string {
  const min = Math.floor((now / 1000 - seconds) / 60);
  if (min < 1) return t('mkt.age.now');
  if (min < 60) return t('mkt.age.min', { n: min });
  if (min < 48 * 60) return t('mkt.age.hours', { n: Math.floor(min / 60) });
  return t('mkt.age.days', { n: Math.floor(min / 1440) });
}
