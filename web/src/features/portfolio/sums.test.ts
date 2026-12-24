// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { linesOf } from './holdings';
import { positionColumns, type Column } from './columns';
import { rowsOf, type Row } from './live';
import { sumOf, wholeOf } from './sums';
import type { Holding, Portfolio, Report, Tx } from './types';

const TODAY = '2026-12-16';
const h = (symbol: string, more: Partial<Holding>): Holding => ({ symbol, short: false, name: '', kind: 'stock', currency: 'USD', point: 1, qty: '10', average: 0, cost: 0, ownCost: 0, price: null, priceOn: '', traded: false, rate: 1, value: null, realised: 0, ownRealised: 0, income: 0, fees: 0, in: 0, out: 0, before: 0, dayIn: 0, dayOut: 0, first: '', last: '', yearly: null, ...more });
const tx = (type: Tx['type'], symbol: string, qty: string, price: string): Tx => ({ id: `${type}${symbol}`, type, date: '2026-01-05', seq: 1, symbol, qty, price });

// 10 A for 90, now 110, yesterday 100; 4 B for 50 HKD at 0.125 a dollar, now 60, yesterday 64; 5 C sold short for 20, now 26,
// yesterday 25; D was sold, 30 won of 200; E has no price. Cash 1000.
const holdings = [
  h('US:A', { qty: '10', cost: 900, in: 900, price: 100, value: 1000, income: 7, fees: 2 }),
  h('HK:B', { qty: '4', cost: 25, in: 25, price: 64, value: 32, rate: 0.125, currency: 'HKD', kind: 'fund' }),
  h('US:C', { qty: '5', short: true, cost: 100, in: 100, price: 25, value: 2 * 100 - 125 }),
  h('US:D', { qty: '0', cost: 0, in: 200, realised: 30 }),
  h('US:E', { qty: '1', cost: 40, in: 40 }),
];
const txs = [tx('buy', 'US:A', '10', '90'), tx('buy', 'HK:B', '4', '50'), tx('short', 'US:C', '5', '20')];
const quotes: Record<string, { last: number; open: number }> = { 'US:A': { last: 110, open: 100 }, 'HK:B': { last: 60, open: 64 }, 'US:C': { last: 26, open: 25 } };
const report = { value: 1000 + 1000 + 32 + 75, invested: 0, free: 1000, fees: 0, holdings } as unknown as Report;
const { rows, totals } = rowsOf(report, { txs } as unknown as Portfolio, (s) => quotes[s], TODAY);

it('the sums of the holdings are those of their columns, and with the cash the value of the portfolio', () => {
  const s = sumOf(rows);
  expect(s).toMatchObject({ n: 5, without: 1, realised: 30, income: 7 });
  expect(s.value).toBeCloseTo(10 * 110 + 4 * 60 * 0.125 - 5 * 26);
  expect((s.value as number) + totals.free + totals.aside).toBeCloseTo(totals.value);
  expect(s.day).toBeCloseTo(100 - 4 * 4 * 0.125 - 5);
  expect(s.day).toBeCloseTo(totals.day as number);
  expect(s.dayPart).toBeCloseTo(93 / (1000 + 32 + 125));
  expect(s.open).toBeCloseTo(200 + 5 - 30);
  expect(s.open).toBeCloseTo(totals.open);
  // Of what was paid for those with a price
  expect(s.openPart).toBeCloseTo(175 / (900 + 25 + 100));
  expect(s.total).toBeCloseTo(175 + 30 + 7 - 2);
  expect(s.totalPart).toBeCloseTo(210 / (900 + 25 + 100 + 200));
  expect(s.share).toBeCloseTo((1100 + 30 + 130) / (1100 + 30 + 130 + 1000));
});

it('without a price or without anything held there is no sum, and not 0', () => {
  expect(sumOf(rows.filter((x) => x.h.symbol === 'US:E'))).toMatchObject({ value: null, open: null, openPart: null, total: null, day: null, without: 1 });
  expect(sumOf(rows.filter((x) => x.h.symbol === 'US:D'))).toMatchObject({ value: null, share: null, total: 30, totalPart: 0.15 });
  expect(sumOf([])).toMatchObject({ n: 0, value: null, realised: 0 });
});

it('groups stand with the largest first, each before its rows, and their sums make the whole', () => {
  const cols = positionColumns('USD');
  const col = (id: string): Column => cols.find((c) => c.id === id) as Column;
  const names = (id: string, dir: 'asc' | 'desc', by: ((x: Row) => string) | null, folded: string[] = []): string[] => linesOf(rows, col(id), dir, by, new Set(folded)).map((l) => ('x' in l ? l.x.h.symbol : `[${l.name} ${l.sum.n}]`));
  expect(names('value', 'desc', null)).toEqual(['US:A', 'HK:B', 'US:C', 'US:D', 'US:E']);
  expect(names('value', 'desc', (x) => x.h.currency)).toEqual(['[USD 4]', 'US:A', 'US:C', 'US:D', 'US:E', '[HKD 1]', 'HK:B']);
  expect(names('symbol', 'asc', (x) => x.h.currency, ['USD'])).toEqual(['[HKD 1]', 'HK:B', '[USD 4]']);
  const parts = linesOf(rows, col('value'), 'desc', (x) => x.h.currency, new Set()).flatMap((l) => ('x' in l ? [] : [l.sum]));
  expect(parts.reduce((n, s) => n + (s.value as number), 0)).toBeCloseTo(sumOf(rows).value as number);
  expect(parts.reduce((n, s) => n + (s.total as number), 0)).toBeCloseTo(sumOf(rows).total as number);
});

it('a figure of the whole counts each company by its value, a price to earnings by what is earned', () => {
  // 1100 of A at 20 times its earnings and 30 of B at 5 times: 55 and 6 are earned with 1130. What is sold short is not owned.
  const pe: Record<string, number | null> = { 'US:A': 20, 'HK:B': 5, 'US:C': 100, 'US:D': 3, 'US:E': 9 };
  const of = (x: Row): number | null => pe[x.h.symbol];
  expect(wholeOf('pe', rows, of)).toEqual({ v: 1130 / 61, n: 2, all: 2 });
  expect(wholeOf('yield', rows, of)?.v).toBeCloseTo((1100 * 20 + 30 * 5) / 1130);
  expect(wholeOf('beta1', rows, (x) => (x.h.symbol === 'US:A' ? 1.2 : undefined))).toEqual({ v: 1.2, n: 1, all: 2 });
  expect([wholeOf('volume', rows, of), wholeOf('pe', rows, () => null), wholeOf('pe', [], of)]).toEqual([null, null, null]);
});
