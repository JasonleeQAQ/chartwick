import { t } from '../../core/i18n';
import { NUMBERS, rangeText, type Condition } from './model';
import { CANDLE_SIDES, CANDLES, candlesIn, gradeOf, TECHNICAL_GROUP_IDS, TECHNICAL_GROUPS, type CandleSide, type TechnicalId } from './technical';
import './technical-messages';
import type { StockReply, StockRow } from './types';

/** An entry for each technical column, in parts: `entry` makes one. */
export const groupEntries = <T>(entry: (id: TechnicalId) => T): Array<{ label: string; icon: string; submenu: T[] }> =>
  TECHNICAL_GROUP_IDS.map((g) => ({ label: `mkt.group.${g}`, icon: '', submenu: TECHNICAL_GROUPS[g].map(entry) }));

const candleName = (id: string): string => t(`mkt.candle.${id}`);
export const candleNames = (bits: number): string => candlesIn(bits).map(([, id]) => candleName(id)).join(', ');
export const gradeName = (v: number): string => t(`mkt.grade.${gradeOf(v)}`);

const SIDES = Object.keys(CANDLE_SIDES) as CandleSide[];
const isRange = (c: Pick<Condition, 'from' | 'to'>, [a, b]: readonly [number, number]): boolean => c.from === a && c.to === b;
const GRADES = [['strongBuy', 0.5, undefined], ['buyMore', 0.1, undefined], ['neutral', -0.1, 0.1], ['sellMore', undefined, -0.1], ['strongSell', undefined, -0.5]] as const;

/** A condition's range in words, where numbers would say nothing. */
export function conditionText(c: Condition): string {
  const kind = NUMBERS[c.col];
  if (kind === 'candles') {
    const side = SIDES.find((s) => isRange(c, CANDLE_SIDES[s]));
    const one = CANDLES.find(([code]) => isRange(c, [code, code]));
    if (side) return t(`mkt.candles.${side}`);
    if (one) return candleName(one[1]);
  }
  if (kind === 'rating') {
    const grade = GRADES.find(([, a, b]) => c.from === a && c.to === b);
    if (grade) return t(`mkt.grade.${grade[0]}`);
  }
  return rangeText(c, kind);
}

const dayText = (day: string): string => new Date(`${day}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });

/** How many stocks have the technical columns, and of which day they are. */
export function technicalText(r: StockReply): string {
  const x = r.technical;
  if (!x) return '';
  const n = (v: number): string => v.toLocaleString('en-US');
  if (x.stocks === 0) return `· ${t('mkt.tech.none')}`;
  return `· ${t(x.live ? 'mkt.tech.live' : 'mkt.tech', { n: n(x.stocks), all: n(r.count), day: x.day ? dayText(x.day) : '' })}`;
}

/** Stocks that a condition cannot be asked about */
export const unknownText = (r: StockReply): string => (r.unknown ? `· ${t('mkt.unknown', { n: r.unknown.toLocaleString('en-US') })}` : '');

/** The number behind a word, and names a narrow column cuts off */
export function cellTip(c: string, r: StockRow): string | undefined {
  if (c === 'candles') return r.candles ? candleNames(r.candles) : undefined;
  const v = c === 'rating' || c === 'ratingAvg' || c === 'ratingOsc' ? r[c] : undefined;
  return v === undefined ? undefined : v.toFixed(2);
}

/** What is still missing for them, '' for nothing */
export function technicalNotice(r: StockReply): string {
  const x = r.technical;
  if (!x?.left) return '';
  const vars = { n: x.stocks.toLocaleString('en-US'), left: x.left.toLocaleString('en-US') };
  if (x.next) return t('mkt.tech.refused', { ...vars, time: whenText(x.next) });
  return x.until ? t('mkt.tech.reading', { ...vars, time: whenText(x.until) }) : '';
}

/** A time of today, or of another day with the day */
function whenText(seconds: number): string {
  const at = new Date(seconds * 1000);
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}
