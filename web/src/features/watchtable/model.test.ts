// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { setLang } from '../../core/i18n';
import { epsHint, isBehind, peHint, type Earnings } from '../../panels/details/ratio';
import type { Financials, MarketFacts, Period, Stats } from '../../panels/details/api';
import { Feed, type Want } from './feed';
import { applies, inDollars, priceEarnings, readTable, shareEarnings, summary, TABLES, yearFigure, type Known1 } from './model';
import { mergeNews } from './news';
import { group } from './shares';
import { cellText } from './text';

const period = (end: string, revenue: number | null, income: number | null = 1): Period => ({ end, revenue, income, operating: null, eps: null, cash: null, assets: null, liabilities: null, equity: null });
const reports = (quarters: Period[], years: Period[], eps?: number): Financials => ({ name: 'X', currency: 'USD', quarters, years, filed: '', source: 'SEC', ...(eps === undefined ? {} : { eps12: { value: eps, date: new Date().toISOString().slice(0, 10), filed: '' } }) });
const four = [period('2025-12-31', 1, 2), period('2026-03-31', 2, 2), period('2026-06-30', 3, 2), period('2026-09-30', 4, 2)];
const known = (part: Partial<Known1>): Known1 => ({ symbol: 'US:X', info: undefined, quote: undefined, stats: undefined, rating: undefined, market: undefined, coin: undefined, events: undefined, financials: undefined, ...part });

describe('figures of twelve months', () => {
  it('adds the last four quarters, or takes the year where one is missing or newer', () => {
    expect(yearFigure(reports(four, [period('2025-12-31', 7)]), 'revenue')).toEqual({ v: 10, end: '2026-09-30' });
    expect(yearFigure(reports([four[0], four[1], four[3]], [period('2025-12-31', 7)]), 'revenue')).toEqual({ v: 7, end: '2025-12-31' });
    expect(yearFigure(reports([period('2025-03-31', 1), ...four.slice(1)], [period('2025-12-31', 7)]), 'revenue')).toEqual({ v: 7, end: '2025-12-31' });
    expect(yearFigure(reports(four, [period('2026-12-31', 9)]), 'revenue')).toEqual({ v: 9, end: '2026-12-31' });
    expect(yearFigure(reports([], []), 'revenue')).toBeNull();
  });
  it('has a price to earnings that is the price shown to the earnings a share shown', () => {
    const cells = (market: MarketFacts, last = 341.54) => {
      const x = known({ quote: { symbol: 'US:X', last, open: 10, chg: 0 }, market });
      return [cellText(shareEarnings(x), 'price'), cellText(priceEarnings(x), 'ratio')];
    };
    const x: MarketFacts = { cap: 4.96e12, pe: 37.5, eps: 8.98, epsEnd: '2026-09-26' };
    expect(cells(x)).toEqual(['8.98', '38.03']);
    expect(cells(x, 359.2)).toEqual(['8.98', '40.00']);
    expect(cells({ eps: 0.1658, pe: 1 }, 10)).toEqual(['0.1658', '60.31']);
    expect(cells({ pe: 34.88, peFrom: 'income', epsEnd: '2026-09-30' })).toEqual(['—', '34.88']);
    expect(cells({ eps: -1.2, peWhy: 'loss' })).toEqual(['-1.20', '—']);
    expect(shareEarnings(known({})).v).toBeUndefined();
  });
  it('knows when the filings have a newer quarter than the ratio', () => {
    const f = (date: string, part: Partial<Financials> = {}): Financials => ({ ...reports([], []), eps12: { value: 1, date, filed: '' }, ...part });
    const m = { pe: 1, eps: 1, epsEnd: '2026-09-03' };
    expect([isBehind(m, f('2026-12-03')), isBehind({ peWhy: 'few' }, f('2026-12-03'))]).toEqual([true, true]);
    expect([isBehind(m, f('2026-09-03')), isBehind(m, f('2026-12-03', { splitsUnknown: true })), isBehind(m, reports([], [])), isBehind(undefined, f('2026-12-03')), isBehind(m, null)]).toEqual([false, false, false, false, false]);
  });
  it('says what each number is, or why there is none', () => {
    expect(peHint({ pe: 38, eps: 8.98, epsEnd: '2026-09-26' })).toBe('Price / diluted earnings per share of the four quarters to 2026-09-26, 8.98 USD. Source: SEC filings.');
    expect(peHint({ pe: 34, peFrom: 'income', epsEnd: '2026-09-30' })).toContain('stands in');
    for (const lang of ['zh', 'en'] as const) {
      setLang(lang);
      const all = [{ pe: 1, eps: 1 }, { pe: 1, peFrom: 'income' }, { pe: 1, peFrom: 'quote' }, ...['loss', 'few', 'unfiled', 'unsure', 'reading'].map((peWhy) => ({ peWhy }))] as Earnings[];
      const texts = [...all.map(peHint), epsHint({ epsEnd: '' })];
      expect(new Set(texts).size).toBe(9);
      expect(texts.filter((s) => s.startsWith('pe.'))).toEqual([]);
    }
  });
});

describe('cells', () => {
  it('tells what is not known yet from what there is not', () => {
    const cap = TABLES.price.find((c) => c.id === 'cap')!;
    expect([cap.of(known({})).v, cap.of(known({ market: null })).v, cap.of(known({ market: {} })).v, cap.of(known({ market: { cap: 5 } })).v]).toEqual([undefined, null, null, 5]);
    expect([undefined, null, NaN].map((v) => cellText({ v }, 'price'))).toEqual(['…', '—', '—']);
  });
  it('measures a span to the price of now', () => {
    const stats = { spans: [{ id: '1W', base: 80, date: '' }], day: null } as unknown as Stats;
    const x = known({ stats, quote: { symbol: 'US:X', last: 100, open: 90, chg: 0 } });
    expect(TABLES.performance.map((c) => c.of(x).v)).toEqual([25, null, null, null, null, null, null, null]);
  });
  it('writes the currency unless it is the dollar', () => {
    expect(cellText({ v: 12, currency: 'USD' }, 'price')).toBe('12.00');
    expect(cellText({ v: 366.603, currency: 'USD', turned: true }, 'price', { id: 'last', decimals: 3 })).toBe('366.60');
    expect(cellText({ v: 2.5e12, currency: 'TWD' }, 'money')).toBe('2.50T TWD');
    expect([cellText({ v: 1.5 }, 'percent', { signed: true }), cellText({ v: '2027-01-28', guess: true }, 'date')]).toEqual(['+1.50%', '≈ 2027-01-28']);
  });
});

describe('dollars', () => {
  const rate = (s: string) => ({ 'FX:USDHKD': 8, 'FX:EURUSD': 1.25 })[s];
  it('goes by the pair the right way round, and leaves alone what has no rate', () => {
    expect(inDollars({ v: 80, currency: 'HKD' }, rate)).toEqual({ v: 10, currency: 'USD', turned: true });
    expect(inDollars({ v: 80, currency: 'EUR' }, rate)).toEqual({ v: 100, currency: 'USD', turned: true });
    expect(inDollars({ v: 80, currency: 'JPY' }, rate)).toEqual({ v: 80, currency: 'JPY' });
    expect(inDollars({ v: 80, currency: 'KRW' }, rate)).toEqual({ v: 80, currency: 'KRW' });
    expect(inDollars({ v: 80, currency: '' }, rate)).toEqual({ v: 80, currency: '' });
  });
  it('sums up one currency only', () => {
    expect(summary([{ v: 1 }, { v: 9 }, { v: 2 }, { v: null }, { v: undefined }])).toMatchObject({ min: 1, max: 9, mean: 4, median: 2, n: 3 });
    expect(summary([{ v: 1 }, { v: 2 }])).toMatchObject({ median: 1.5 });
    expect(summary([{ v: 1, currency: 'USD' }, { v: 2, currency: 'HKD' }])).toBe('mixed');
    expect(summary([{ v: null }])).toBeNull();
  });
});

describe('the list as a whole', () => {
  it('has a headline once, with all symbols it is of', () => {
    const n = (url: string, time: number) => ({ url, time, title: url, source: 'x' });
    expect(mergeNews([{ symbol: 'A', list: [n('1', 10), n('2', 30)] }, { symbol: 'B', list: [n('1', 10), n('3', 20)] }]).map((x) => [x.url, x.symbols])).toEqual([['2', ['A']], ['3', ['B']], ['1', ['A', 'B']]]);
  });
  it('counts symbols by a name, without those that have none', () => {
    const names: Record<string, string | null | undefined> = { a: 'x', b: 'y', c: 'y', d: null, e: undefined };
    expect(group(Object.keys(names), (s) => names[s])).toEqual({ slices: [{ name: 'y', symbols: ['b', 'c'] }, { name: 'x', symbols: ['a'] }], open: 1 });
  });
  it('asks only for what can be', () => {
    expect([applies('market', 'US:AAPL', undefined), applies('market', 'US:AAPL/US:MSFT', undefined), applies('events', 'KRX:005930', undefined), applies('stats', 'KRX:005930', undefined)]).toEqual([true, false, false, true]);
  });
  it('reads settings of another version', () => {
    expect(readTable({ tab: 'gone', dollars: 1, sort: { price: { col: 'pct', up: true }, risk: { col: 'gone' }, news: { col: 'last' } } })).toEqual({ tab: 'price', dollars: false, sort: { price: { col: 'pct', up: true } }, group: 'section' });
    expect(readTable({ group: 'industry' }).group).toBe('industry');
    expect(readTable(null).tab).toBe('price');
  });
});

describe('reading', () => {
  it('keeps the strict sources to one at a time, drops what is not wanted any more, and does not ask twice', async () => {
    const done: Array<() => void> = [];
    const asked: string[] = [];
    let slow = 0;
    let most = 0;
    const feed = new Feed((kind: Want, symbol) => {
      asked.push(`${kind} ${symbol}`);
      if (kind === 'financials') most = Math.max(most, ++slow);
      return new Promise((ok, no) => done.push(() => { if (kind === 'financials') slow--; (symbol === 'bad' ? no : ok)(new Error('x')); }));
    });
    const flush = async (): Promise<void> => { for (const f of done.splice(0)) f(); await new Promise((r) => setTimeout(r)); };
    const jobs = (kind: Want, list: string[]) => list.map((symbol) => ({ kind, symbol, arg: '' }));
    feed.want([...jobs('financials', ['bad', 'b', 'c']), ...jobs('stats', ['a', 'b', 'c', 'd'])]);
    expect(asked).toEqual(['stats a', 'stats b', 'stats c', 'financials bad']);
    expect(feed.open).toBe(7);
    await flush();
    expect(feed.get('financials', 'bad')).toBeNull();
    feed.want(jobs('financials', ['c', 'bad']));
    await flush();
    await flush();
    expect(asked).toEqual(['stats a', 'stats b', 'stats c', 'financials bad', 'stats d', 'financials b', 'financials c']);
    expect([most, feed.open]).toEqual([1, 0]);
    // What was refused is told, also where an older value is still shown.
    expect(feed.refused).toBe(1);
    feed.want(jobs('financials', ['c']));
    expect(feed.refused).toBe(0);
  });
  it('asks for the market values again once the first ratio is there, and then no more for those without one', async () => {
    let filed = false;
    const asked: string[] = [];
    const feed = new Feed((_kind, symbol) => {
      asked.push(symbol);
      return Promise.resolve(filed && symbol === 'a' ? { pe: 20 } : { cap: 1 });
    });
    const want = async (...list: string[]): Promise<void> => {
      feed.want(list.map((symbol) => ({ kind: 'market', symbol, arg: '' })));
      await new Promise((r) => setTimeout(r));
    };
    await want('fund', 'b');
    filed = true;
    await want('a', 'fund', 'b');
    await want('a', 'fund', 'b');
    await want('a', 'fund', 'b');
    expect(asked).toEqual(['fund', 'b', 'a', 'fund', 'b']);
  });
});
