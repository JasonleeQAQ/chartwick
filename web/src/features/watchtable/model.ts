import { route } from '../../chart/convert/model';
import { yearOfDividends } from '../../panels/details/dates';
import { isOld } from '../../panels/details/block';
import { priceNow } from '../../panels/details/price';
import { peAt } from '../../panels/details/ratio';
import type { Coin, Corporate, Financials, Known, MarketFacts, Period, Rating, Stats } from '../../panels/details/api';
import type { QuoteItem, SymbolInfo } from '../../net/types';
import { GROUPS, type Group } from '../../panels/watchlist/arrange';
import type { Want } from './feed';

export const TABS = ['price', 'financials', 'performance', 'risk', 'technical', 'earnings', 'dividends', 'news', 'share'] as const;
export type TableTab = (typeof TABS)[number];

/** All that is known of one symbol; undefined is not known yet, null is that there is nothing. */
export interface Known1 {
  symbol: string;
  info: SymbolInfo | null | undefined;
  quote: QuoteItem | undefined;
  stats: Stats | null | undefined;
  rating: Rating | null | undefined;
  market: MarketFacts | null | undefined;
  coin: Known<Coin> | null | undefined;
  events: Corporate | null | undefined;
  financials: Known<Financials> | null | undefined;
}

export type Unit = 'price' | 'money' | 'count' | 'percent' | 'ratio' | 'grade' | 'date' | 'points';
export interface Cell {
  /** Undefined is not known yet, null is that there is none. */
  v: number | string | null | undefined;
  /** What a price or an amount is in */
  currency?: string;
  /** The day the figure is of, where that is long ago */
  old?: string;
  /** Only expected by the source */
  guess?: boolean;
  /** Turned into dollars: the decimals of its market say nothing about it. */
  turned?: boolean;
}
export interface Col {
  id: string;
  unit: Unit;
  needs: readonly Want[];
  /** Up is good and down is bad */
  signed?: boolean;
  of(x: Known1): Cell;
}

const NONE: Cell = { v: null };
const WAIT: Cell = { v: undefined };
/** The cell of a part, once that is known */
const from = <T>(part: T | null | undefined, of: (p: T) => Cell): Cell => (part === undefined ? WAIT : part === null ? NONE : of(part));
const plain = (v: number | string | null | undefined): Cell => ({ v: v ?? null });

const lastOf = (x: Known1): number | undefined => priceNow(x.quote, x.stats)?.last;
const live = (x: Known1, of: (q: { last: number; before: number | null }) => Cell): Cell => {
  const now = priceNow(x.quote, x.stats);
  return now ? of(now) : x.stats === undefined ? WAIT : NONE;
};
const own = (x: Known1): string => x.info?.currency ?? '';

/** A figure of twelve months: of the last four quarters, or of the last year where that is newer or all there is. */
export function yearFigure(f: Financials, id: 'revenue' | 'income'): { v: number; end: string } | null {
  const four = f.quarters.slice(-4);
  const whole = four.length === 4 && Date.parse(four[3].end) - Date.parse(four[0].end) < 300 * 86_400_000;
  const sum = whole && four.every((p) => p[id] !== null) ? { v: four.reduce((s, p) => s + (p[id] as number), 0), end: four[3].end } : null;
  const last: Period | undefined = f.years.at(-1);
  const year = last && last[id] !== null ? { v: last[id], end: last.end } : null;
  return sum && year ? (year.end > sum.end ? year : sum) : (sum ?? year);
}

/** Earnings a share and the price to them, of the same four quarters */
export const shareEarnings = (x: Known1): Cell => from(x.market, (m) => ({ v: m.eps ?? null, currency: 'USD' }));
export const priceEarnings = (x: Known1): Cell => from(x.market, (m) => plain(peAt(m, lastOf(x))));

const report = (id: 'revenue' | 'income') => (x: Known1): Cell =>
  from(x.financials, ({ data }) => {
    const y = data && yearFigure(data, id);
    return y ? { v: y.v, currency: data.currency, ...(isOld(y.end) ? { old: y.end } : {}) } : NONE;
  });
const worth = (x: Known1): Cell => {
  if (x.info?.kind === 'crypto') return from(x.coin, ({ data }) => ({ v: data?.cap ?? null, currency: 'USD' }));
  return from(x.market, (m) => ({ v: m.cap ?? null, currency: 'USD' }));
};
const span = (id: string): Col => ({
  id: `span.${id}`,
  unit: 'percent',
  needs: ['stats'],
  signed: true,
  of: (x) => from(x.stats, (s) => live(x, ({ last }) => plain(s.spans.filter((p) => p.id === id).map((p) => 100 * (last / p.base - 1))[0]))),
});
const beta = (years: number): Col => ({ id: `beta${years}`, unit: 'ratio', needs: ['stats'], of: (x) => from(x.stats, (s) => plain(s.beta.find((b) => b.years === years)?.value)) });
const swing = (id: 'day' | 'week' | 'month' | 'year'): Col => ({
  id: `swing.${id}`,
  unit: 'percent',
  needs: ['stats'],
  of: (x) => from(x.stats, (s) => plain(s.volatility[id] === null ? null : 100 * s.volatility[id])),
});
const grade = (id: 'rating' | 'averages' | 'oscillators'): Col => ({ id, unit: 'grade', needs: ['rating'], of: (x) => from(x.rating, (r) => plain(r.bars < 30 ? null : r[id])) });
const oscillator = (id: string, unit: Unit): Col => ({
  id,
  unit,
  needs: ['rating'],
  of: (x) => from(x.rating, (r) => ({ v: r.votes.oscillators.find((o) => o.id === id)?.value ?? null, ...(unit === 'price' ? { currency: own(x) } : {}) })),
});

const today = (): string => new Date().toISOString().slice(0, 10);
const corporate = (kind: 'earnings' | 'dividend', of: (list: NonNullable<Corporate['events']>, now: string) => Cell) => (x: Known1): Cell =>
  from(x.events, (e) => of((e.events ?? []).filter((v) => v.kind === kind).sort((a, b) => a.date.localeCompare(b.date)), today()));
const reported = (of: (e: NonNullable<Corporate['events']>[number]) => number | string | undefined) =>
  corporate('earnings', (list) => {
    const last = list.filter((e) => e.eps !== undefined).at(-1);
    return last ? { v: of(last) ?? null, ...(isOld(last.date) ? { old: last.date } : {}) } : NONE;
  });
/** The dividend to come, or the last there was */
const dividend = (of: (e: NonNullable<Corporate['events']>[number]) => Cell) =>
  corporate('dividend', (list, now) => {
    const e = list.find((d) => d.date > now) ?? list.at(-1);
    if (!e) return NONE;
    return { ...of(e), ...(isOld(e.date) ? { old: e.date } : {}) };
  });
const paidInYear = (x: Known1): Cell =>
  from(x.events, (e) => {
    const list = e.events ?? [];
    return { v: yearOfDividends(list, today()), currency: list.find((d) => d.kind === 'dividend')?.currency ?? 'USD' };
  });

const LAST: Col = { id: 'last', unit: 'price', needs: ['stats'], of: (x) => live(x, ({ last }) => ({ v: last, currency: own(x) })) };
const CAP: Col = { id: 'cap', unit: 'money', needs: ['market', 'coin'], of: worth };
const YIELD: Col = {
  id: 'yield',
  unit: 'percent',
  needs: ['events', 'stats'],
  of: (x) => {
    const paid = paidInYear(x);
    return typeof paid.v === 'number' ? live(x, ({ last }) => plain((100 * (paid.v as number)) / last)) : paid;
  },
};

export const TABLES: Record<Exclude<TableTab, 'news' | 'share'>, readonly Col[]> = {
  price: [
    LAST,
    { id: 'pct', unit: 'percent', needs: ['stats'], signed: true, of: (x) => live(x, ({ last, before }) => plain(before ? 100 * (last / before - 1) : null)) },
    { id: 'chg', unit: 'price', needs: ['stats'], signed: true, of: (x) => live(x, ({ last, before }) => ({ v: before === null ? null : last - before, currency: own(x) })) },
    // The bars have the volume of a session, a coin's quote that of 24 hours.
    { id: 'volume', unit: 'count', needs: ['stats'], of: (x) => (x.quote?.vol !== undefined ? plain(x.quote.vol) : from(x.stats, (s) => plain(x.info?.hasVolume === false ? null : s.day?.volume))) },
    { id: 'volume10', unit: 'count', needs: ['stats'], of: (x) => from(x.stats, (s) => plain(x.info?.hasVolume === false ? null : s.volume10)) },
    CAP,
  ],
  financials: [
    { id: 'revenue', unit: 'money', needs: ['financials'], of: report('revenue') },
    { id: 'income', unit: 'money', needs: ['financials'], signed: true, of: report('income') },
    { id: 'eps', unit: 'price', needs: ['market'], of: shareEarnings },
    { id: 'pe', unit: 'ratio', needs: ['market', 'stats'], of: priceEarnings },
    beta(1),
    { id: 'paid', unit: 'price', needs: ['events'], of: paidInYear },
    YIELD,
  ],
  performance: ['1W', '1M', '3M', '6M', 'YTD', '1Y', '5Y', 'All'].map(span),
  risk: [beta(1), beta(3), beta(5), swing('day'), swing('week'), swing('month'), swing('year')],
  technical: [grade('rating'), grade('averages'), grade('oscillators'), oscillator('rsi', 'points'), oscillator('momentum', 'price'), oscillator('ao', 'price'), oscillator('cci', 'points')],
  earnings: [
    {
      id: 'next',
      unit: 'date',
      needs: ['events'],
      of: corporate('earnings', (list, now) => {
        const next = list.find((e) => e.date >= now && e.eps === undefined);
        return next ? { v: next.date, guess: next.expected === true } : NONE;
      }),
    },
    { id: 'reported', unit: 'date', needs: ['events'], of: reported((e) => e.date) },
    { id: 'estimate', unit: 'ratio', needs: ['events'], of: reported((e) => e.forecast) },
    { id: 'actual', unit: 'ratio', needs: ['events'], of: reported((e) => e.eps) },
    { id: 'surprise', unit: 'percent', needs: ['events'], signed: true, of: reported((e) => e.surprise) },
    CAP,
  ],
  dividends: [
    { id: 'exDate', unit: 'date', needs: ['events'], of: dividend((e) => ({ v: e.date })) },
    { id: 'payDate', unit: 'date', needs: ['events'], of: dividend((e) => plain(e.paid)) },
    { id: 'amount', unit: 'price', needs: ['events'], of: dividend((e) => ({ v: e.amount ?? null, currency: e.currency ?? 'USD' })) },
    { id: 'paid', unit: 'price', needs: ['events'], of: paidInYear },
    YIELD,
  ],
};
export const hasColumns = (tab: TableTab): tab is keyof typeof TABLES => tab in TABLES;

/** Whether there can be anything of the kind for a symbol: what cannot be is not asked for. */
export function applies(kind: Want, symbol: string, info: SymbolInfo | null | undefined): boolean {
  if (kind === 'coin') return info?.kind === 'crypto';
  if (kind === 'market' || kind === 'events' || kind === 'financials') return /^US:[^*/+()\s]+$/.test(symbol);
  return true;
}

/** Pairs a currency is turned into dollars by; null where none leads there. */
export const toDollars = (currency: string): Array<{ op: '*' | '/'; symbol: string }> | null =>
  currency ? (route(currency, 'USD')?.map((s) => ({ op: s.op, symbol: `FX:${s.pair}` })) ?? null) : null;

/** The cell in dollars, or as it is where no rate is known. */
export function inDollars(cell: Cell, rate: (symbol: string) => number | undefined): Cell {
  const { v, currency } = cell;
  if (typeof v !== 'number' || currency === undefined || currency === 'USD') return cell;
  const steps = toDollars(currency);
  let to = v;
  for (const s of steps ?? []) {
    const r = rate(s.symbol);
    if (!r) return cell;
    to = s.op === '*' ? to * r : to / r;
  }
  return steps ? { ...cell, v: to, currency: 'USD', turned: true } : cell;
}

export interface Sum {
  min: number;
  max: number;
  mean: number;
  median: number;
  /** Of how many */
  n: number;
  currency?: string;
}

/** Of the numbers of a column; null without any, 'mixed' where they are in several currencies. */
export function summary(cells: readonly Cell[]): Sum | 'mixed' | null {
  const known = cells.filter((c): c is Cell & { v: number } => typeof c.v === 'number' && Number.isFinite(c.v));
  if (known.length === 0) return null;
  const { currency } = known[0];
  if (known.some((c) => c.currency !== currency)) return 'mixed';
  const list = known.map((c) => c.v).sort((a, b) => a - b);
  const mid = list.length >> 1;
  return {
    min: list[0],
    max: list[list.length - 1],
    mean: list.reduce((a, b) => a + b, 0) / list.length,
    median: list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2,
    n: list.length,
    currency,
  };
}

export interface TableSettings {
  tab: TableTab;
  dollars: boolean;
  /** Of each table; without it the rows are as in the list */
  sort: Partial<Record<TableTab, { col: string; up: boolean }>>;
  /** What the rows stand under. The user's sections are for the order of the list: put in order by a column, all rows are one table. */
  group: Group;
}

/** What is stored may come from another version. */
export function readTable(raw: unknown): TableSettings {
  const o = (raw ?? {}) as Partial<Record<keyof TableSettings, unknown>>;
  const sort: TableSettings['sort'] = {};
  for (const tab of TABS) {
    const s = (o.sort as Partial<Record<string, { col?: unknown; up?: unknown } | null>> | null | undefined)?.[tab];
    if (s && hasColumns(tab) && (s.col === 'symbol' || TABLES[tab].some((c) => c.id === s.col))) sort[tab] = { col: s.col as string, up: s.up === true };
  }
  return { tab: TABS.find((x) => x === o.tab) ?? 'price', dollars: o.dollars === true, sort, group: GROUPS.find((g) => g === o.group) ?? 'section' };
}
