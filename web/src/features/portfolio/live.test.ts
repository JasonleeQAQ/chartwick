import { expect, it } from 'vitest';
import { rowsOf } from './live';
import type { Holding, Portfolio, Report, Tx } from './types';

const TODAY = '2026-12-16';
const h = (more: Partial<Holding>): Holding => ({ symbol: 'US:A', short: false, name: '', kind: 'stock', currency: 'USD', point: 1, qty: '10', average: 90, cost: 900, ownCost: 900, price: 100, priceOn: '2026-12-15', traded: false, rate: 1, value: 1000, realised: 0, ownRealised: 0, income: 0, fees: 0, in: 900, out: 0, before: 1000, dayIn: 0, dayOut: 0, first: '', last: '', yearly: null, ...more });
const report = (value: number, invested: number, ...holdings: Holding[]): Report => ({ value, invested, holdings, free: 0, fees: 0 }) as unknown as Report;
const tx = (type: Tx['type'], date: string, qty: string, price: string): Tx => ({ id: `${type}${date}${qty}`, type, date, seq: 1, symbol: 'US:A', qty, price });
const of = (...txs: Tx[]): Portfolio => ({ txs }) as unknown as Portfolio;

it('values with the price of now, and the day measured from the close before', () => {
  const { rows, totals } = rowsOf(report(1000, 900, h({})), of(tx('buy', '2026-01-01', '10', '90')), () => ({ last: 110, open: 100 }), TODAY);
  expect(rows[0]).toMatchObject({ value: 1100, day: 100, dayPart: 0.1, open: 200, live: true, share: 1 });
  expect(totals).toMatchObject({ value: 1100, day: 100, gain: 200 });
  expect(totals.dayPart).toBeCloseTo(0.1);
});

it('what is bought or sold today changes from its own price', () => {
  // 10 since January, 5 more for 105, 3 sold for 120: 12 are left.
  const p = of(tx('buy', '2026-01-01', '10', '90'), tx('buy', TODAY, '5', '105'), tx('sell', TODAY, '3', '120'));
  const { rows } = rowsOf(report(1200, 1065, h({ qty: '12', value: 1200 })), p, () => ({ last: 110, open: 100 }), TODAY);
  expect(rows[0].day).toBeCloseTo(12 * 110 - 10 * 100 + 3 * 120 - 5 * 105);
});

it('a short holding gains when the price falls, in another currency', () => {
  const { rows } = rowsOf(report(110, 90, h({ short: true, cost: 100, value: 110, rate: 0.5, qty: '2', price: 90 })), of(tx('short', '2026-01-01', '2', '100')), () => ({ last: 80, open: 90 }), TODAY);
  expect(rows[0]).toMatchObject({ value: -80, day: 10, open: 20 });
});

it('without a quote the last close stands and no day is told; without a rate nothing is', () => {
  const p = of(tx('buy', '2026-01-01', '10', '90'));
  const a = rowsOf(report(1000, 900, h({})), p, () => undefined, TODAY);
  expect(a.rows[0]).toMatchObject({ value: 1000, day: null, live: false, price: 100 });
  expect(a.totals.day).toBeNull();
  const b = rowsOf(report(0, 0, h({ rate: null, value: null })), p, () => ({ last: 1, open: 1 }), TODAY);
  expect(b.rows[0]).toMatchObject({ value: null, open: null, total: null, share: null });
  expect(b.totals.without).toBe(1);
});

it('a short position is worth what buying it back costs, and all the parts make the value', () => {
  // Two holdings and 20 sold short at 316.38, now at 330.15; what was sold short stands beside it twice.
  const short = h({ symbol: 'US:S', short: true, qty: '20', cost: 6327.6, price: 330.15, value: 2 * 6327.6 - 6603 });
  const r = { ...report(1000 + 6052.2 + 500, 0, h({}), short), free: 500 };
  const { rows, totals } = rowsOf(r, of(), () => undefined, TODAY);
  expect(rows[1].value).toBeCloseTo(-6603);
  expect(rows[1].open).toBeCloseTo(-275.4);
  expect(totals.aside).toBeCloseTo(12655.2);
  expect(rows.reduce((n, x) => n + (x.value as number), 0) + totals.free + totals.aside).toBeCloseTo(totals.value);
  expect(rows.map((x) => x.share).concat(500 / totals.whole).reduce((a, b) => (a as number) + (b as number), 0)).toBeCloseTo(1);
});

it('on credit the shares are those of the holdings and make a hundred, also when nothing of it is one\'s own', () => {
  for (const free of [-900, -5000]) {
    const r = { ...report(3000 + free, 0, h({}), h({ symbol: 'US:B', value: 2000, qty: '20' })), free };
    expect(rowsOf(r, of(), () => undefined, TODAY).rows.map((x) => x.share)).toEqual([1000 / 3000, 2000 / 3000]);
  }
});
