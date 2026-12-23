import { afterEach, describe, expect, it } from 'vitest';
import { prefs } from '../../core/store';
import type { Statements } from '../../panels/details/api';
import { beginOf, gather, logTicks, panesOf, ratioPoints, scaled, summary, type Line, type Source } from './model';
import { graphs, readGraphs, withEntry, type Entry } from './state';

const entries = (...ids: string[]): Entry[] => ids.map((id, slot) => ({ id, slot }));
const sheet = (rows: Statements['rows'], more: Partial<Statements> = {}): Statements => ({
  currency: 'USD', period: 'FQ', quarterly: true, ends: ['2025-03-31', '2025-06-30', '2026-03-31'], filed: ['2025-05-01', '2025-08-01', '2026-05-01'], rows, source: 'SEC', ...more,
});
const day = (d: string): number => Date.parse(`${d}T00:00:00Z`) / 1000;
const source = (of: Partial<Source>): Source => ({ statements: () => undefined, market: () => ({}), prices: () => undefined, ...of });
const line = (values: Array<number | null>, more: Partial<Line> = {}): Line => ({
  key: 'k', symbol: 'US:A', figure: 'TOTAL_REVENUE', kind: 'money', currency: 'USD', unit: 'money USD', reported: true,
  points: values.map((value, i) => ({ at: Date.UTC(2020 + i, 0, 1), day: `${2020 + i}-01-01`, value })), ...more,
});

describe('what is kept', () => {
  afterEach(() => prefs.set('graphs.view', undefined));
  it('reads what another version or anybody may have written', () => {
    expect(readGraphs(undefined)).toMatchObject({ symbols: [], figures: entries('TOTAL_REVENUE', 'NET_INCOME'), period: 'months12', years: 5, scale: 'normal' });
    const v = readGraphs({ symbols: [{ id: 'US:A', slot: 3 }, { id: 'US:A', slot: 1 }, { id: 'US:B', slot: 3 }, { id: 'a|b' }, null, 7], figures: [{ id: 'X' }, { id: 'EBITDA', slot: -1 }], years: 4, scale: 'x', hidden: [1, 'k'] });
    expect(v).toMatchObject({ symbols: [{ id: 'US:A', slot: 3 }, { id: 'US:B', slot: 0 }], figures: entries('EBITDA'), years: 5, scale: 'normal', hidden: ['k'] });
    expect(readGraphs({ symbols: Array.from({ length: 30 }, (_, i) => ({ id: `US:${i}`, slot: 0 })) }).symbols.map((e) => e.slot)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it('keeps the colour of those that stay, and holds nine', () => {
    let list = entries('a', 'b', 'c').filter((e) => e.id !== 'b');
    list = withEntry(list, 'd');
    expect(list).toEqual([{ id: 'a', slot: 0 }, { id: 'c', slot: 2 }, { id: 'd', slot: 1 }]);
    for (const id of 'efghijkl') list = withEntry(list, id);
    expect(list).toHaveLength(9);
    expect(new Set(list.map((e) => e.slot)).size).toBe(9);
  });
  it('shows a company at first, but none again when the last was taken away', () => {
    graphs.suggest('US:MU');
    graphs.suggest('BITSTAMP:BTCUSD');
    expect(graphs.get().symbols).toEqual(entries('US:MU'));
    graphs.set({ hidden: ['US:MU|NET_INCOME', 'US:MU|PRICE', 'US:X|NET_INCOME'] });
    expect(graphs.get().hidden).toEqual(['US:MU|NET_INCOME', 'US:MU|PRICE']);
    graphs.set({ symbols: [] });
    expect(graphs.get()).toMatchObject({ symbols: [], hidden: [] });
  });
});

describe('lines', () => {
  const view = { symbols: entries('US:A'), figures: entries('TOTAL_REVENUE', 'TOTAL_ASSETS'), period: 'months12' as const, price: false };
  it('takes twelve months for what flows and quarters for what is owned', () => {
    const asked: string[] = [];
    const r = gather(view, source({ statements: (_, p) => (asked.push(p), { asOf: 1, data: sheet({ TOTAL_REVENUE: [1, null, 3], TOTAL_ASSETS: [4, 5, 6] }) }) }));
    expect(asked).toEqual(['TTM', 'FQ']);
    expect(r.lines.map((l) => [l.figure, l.unit, l.points.map((p) => p.value)])).toEqual([['TOTAL_REVENUE', 'money USD', [1, null, 3]], ['TOTAL_ASSETS', 'money USD', [4, 5, 6]]]);
    expect(r.lacks).toEqual([]);
  });
  it('says once what is missing', () => {
    expect(gather(view, source({})).lacks).toEqual([{ symbol: 'US:A', why: 'wait' }]);
    expect(gather(view, source({ statements: () => null })).lacks).toEqual([{ symbol: 'US:A', why: 'failed' }]);
    expect(gather(view, source({ statements: () => ({ asOf: 1, data: null }) })).lacks).toEqual([{ symbol: 'US:A', why: 'none' }]);
    expect(gather(view, source({ statements: () => ({ asOf: 1, data: sheet({}) }) })).lacks).toEqual([{ symbol: 'US:A', why: 'missing', figures: ['TOTAL_REVENUE', 'TOTAL_ASSETS'] }]);
    expect(gather(view, source({ statements: () => ({ asOf: 1, data: sheet({}, { ends: [], filed: [], why: 'gap' }) }) })).lacks).toEqual([{ symbol: 'US:A', why: 'gap' }]);
  });
  it('shows years of a company that reports once a year', () => {
    const r = gather(view, source({ statements: (_, p) => ({ asOf: 1, data: p === 'FY' ? sheet({ TOTAL_REVENUE: [1, 2, 3], TOTAL_ASSETS: [1, 2, 3] }, { quarterly: false, currency: 'TWD' }) : sheet({}, { ends: [], quarterly: false, why: 'yearly' }) }) }));
    expect(r.lines.map((l) => l.unit)).toEqual(['money TWD', 'money TWD']);
    expect(r.lacks).toEqual([{ symbol: 'US:A', why: 'yearly' }]);
  });
  it('sets the price against the report that was out by then', () => {
    const prices = { currency: 'USD', t: ['2025-04-01', '2025-05-01', '2025-05-08', '2025-09-01', '2026-06-01'].map(day), c: [10, 10, 10, 12, 20] };
    expect(ratioPoints(prices, { filed: ['2025-05-01', '2025-08-01', '2026-05-01'], values: [2, -1, 4] }).map((p) => [p.day, p.value])).toEqual([['2025-05-08', 5], ['2025-09-01', null], ['2026-06-01', 5]]);
    const pe = { ...view, figures: entries('PRICE_EARNINGS', 'PRICE_SALES', 'MARKET_CAP') };
    const statements = (): { asOf: number; data: Statements } => ({ asOf: 1, data: sheet({ EARNINGS_PER_SHARE_DILUTED: [1, 2, 4], TOTAL_REVENUE: [50, 60, 80], DILUTED_SHARES_OUTSTANDING: [10, 10, 10] }) });
    const got = gather(pe, source({ statements, prices: () => prices }));
    expect(got.lines.map((l) => l.points.at(-1)?.value)).toEqual([5, 2.5, 200]);
    // The reports of a company with several classes of shares are about another one.
    for (const market of [{ peWhy: 'unsure' as const }, { peFrom: 'income' as const }]) expect(gather(pe, source({ statements, prices: () => prices, market: () => market }))).toEqual({ lines: [], lacks: [{ symbol: 'US:A', why: 'ratio', figures: ['PRICE_EARNINGS', 'PRICE_SALES', 'MARKET_CAP'] }] });
    expect(gather(pe, source({ statements, prices: () => null })).lacks).toEqual([{ symbol: 'US:A', why: 'noPrice' }]);
  });
});

describe('scales', () => {
  it('measures by the first value that is seen', () => {
    const l = line([50, 100, null, 150]);
    const from = Date.UTC(2021, 0, 1);
    expect(scaled(l, from, 'percent')).toMatchObject({ base: 100, y: [0, null, 50], bad: false });
    expect(scaled(l, from, 'indexed').y).toEqual([100, null, 150]);
    expect(scaled(l, from, 'normal').y).toEqual([100, null, 150]);
    expect(scaled(line([-5, 10]), 0, 'percent')).toMatchObject({ y: [null, null], bad: true });
    expect(scaled(line([100, -10, 1000]), 0, 'log')).toMatchObject({ y: [2, null, 3], bad: true });
  });
  it('has round amounts on a logarithmic axis', () => {
    expect(logTicks(0, 2, 7).map((v) => Math.round(10 ** v))).toEqual([1, 2, 5, 10, 20, 50, 100]);
    expect(logTicks(0, 12, 4).map((v) => Math.round(10 ** v))).toEqual([1, 1e4, 1e8, 1e12]);
  });
  it('puts one unit on one axis, and all together when they are measured by their beginning', () => {
    const list = [line([1]), line([1], { figure: 'NET_INCOME' }), line([1], { figure: 'NET_MARGIN', unit: 'percent' }), line([1], { unit: 'money EUR' })];
    const count = (scale: 'normal' | 'indexed', apart: boolean): number[] => panesOf(list, { scale, apart }).map((p) => p.lines.length);
    expect(count('normal', false)).toEqual([2, 1, 1]);
    expect(count('indexed', false)).toEqual([4]);
    expect(count('indexed', true)).toEqual([2, 1, 1]);
    expect(count('normal', true)).toEqual([1, 1, 1, 1]);
  });
  it('begins with the reports, not with the price', () => {
    const now = Date.UTC(2026, 11, 23);
    const price = line([1, 2], { reported: false, points: [{ at: 0, day: '1970-01-01', value: 1 }] });
    expect(beginOf([line([null, 1]), price], 0, now)).toBe(Date.UTC(2021, 0, 1));
    expect(beginOf([price], 0, now)).toBe(0);
    expect(beginOf([], 3, now)).toBe(Date.UTC(2023, 11, 23));
  });
  it('sums a line up', () => {
    const s = summary(line([100, 110, 121]), 0);
    expect(s.year).toBeCloseTo(10);
    expect(s.range).toBeCloseTo(21);
    expect(s.pace).toBeCloseTo(10, 1);
    expect(summary(line([20, 25], { kind: 'percent' }), 0)).toMatchObject({ year: 5, range: 5, pace: null });
    expect(summary(line([-1, 5]), 0)).toMatchObject({ year: null, range: null, pace: null });
    expect(summary(line([null]), 0).last).toBeNull();
  });
});
