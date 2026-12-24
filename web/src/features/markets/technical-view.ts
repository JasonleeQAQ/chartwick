import { t } from '../../core/i18n';
import { kindOf, numberWith, rangeText, type Condition, type NumberKind } from './model';
import { CANDLE_SIDES, CANDLES, candlesIn, gradeOf, TECHNICAL_GROUP_IDS, TECHNICAL_GROUPS, type CandleSide, type TechnicalId } from './technical';
import './technical-messages';
import './compare-messages';
import { isNumberText, type Op } from './compare';
import { colName, market, mt } from './market';
import type { StockReply, StockRow } from './types';
import { dayText, whenText } from './when';

/** An entry for each technical column, in parts: `entry` makes one. */
export const groupEntries = <T>(entry: (id: TechnicalId) => T): Array<{ label: string; icon: string; submenu: T[] }> =>
  TECHNICAL_GROUP_IDS.map((g) => ({ label: `mkt.group.${g}`, icon: '', submenu: TECHNICAL_GROUPS[g].filter((id) => market.now.numbers.includes(id)).map(entry) }));

const candleName = (id: string): string => t(`mkt.candle.${id}`);
export const candleNames = (bits: number): string => candlesIn(bits).map(([, id]) => candleName(id)).join(', ');
export const gradeName = (v: number): string => t(`mkt.grade.${gradeOf(v)}`);

const SIDES = Object.keys(CANDLE_SIDES) as CandleSide[];
const isRange = (c: Pick<Condition, 'from' | 'to'>, [a, b]: readonly [number, number]): boolean => c.from === a && c.to === b;
const GRADES = [['strongBuy', 0.5, undefined], ['buyMore', 0.1, undefined], ['neutral', -0.1, 0.1], ['sellMore', undefined, -0.1], ['strongSell', undefined, -0.5]] as const;

/** '> SMA 50', '< 30 or > 70', 'crosses above 30 (3 days)' */
function comparisonText(op: Op, right: string, bars: number | undefined, by: string | undefined, kind: NumberKind): string {
  // The decimals of a small number stay as written: they say how exactly "equal" is meant.
  const one = (x: string): string => (!isNumberText(x) ? colName(x) : Math.abs(Number(x)) >= 1e4 ? numberWith(Number(x), kind) : x + numberWith(0, kind).slice(1));
  if (op === 'out') {
    const [a, b] = right.split(',');
    return t('mkt.op.out.text', { a: one(a), b: one(b) });
  }
  if (by) return t(`mkt.op.${op}.by`, { x: one(right), n: by });
  const text = t(`mkt.op.${op}.text`, { x: one(right) });
  return bars && bars > 1 ? `${text} ${t('mkt.op.bars.text', { n: bars })}` : text;
}

/** A condition's range in words, where numbers would say nothing. */
export function conditionText(c: Condition): string {
  const kind = kindOf(c.col);
  if (c.op && c.right !== undefined) return comparisonText(c.op, c.right, c.bars, c.by, kind);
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
  if (x.next) return mt('mkt.tech.refused', { ...vars, time: whenText(x.next) });
  return x.until ? mt('mkt.tech.reading', { ...vars, time: whenText(x.until) }) : '';
}

/** Within so many seconds the page asks again as it does while the table fills. */
const SOON = 15;
/** Just after a start the figures are still worked out: they are there a moment later. */
export const fillsSoon = (r: Pick<StockReply, 'technical'>, now = Date.now()): boolean => (r.technical?.left ?? 0) > 0 && r.technical?.until !== undefined && r.technical.until * 1000 - now <= SOON * 1000;
