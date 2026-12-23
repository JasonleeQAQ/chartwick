import { expect, it } from 'vitest';
import { rowsOf } from './live';
import type { Holding, Portfolio, Report, Tx } from './types';

const TODAY = '2026-12-16';
const h = (more: Partial<Holding>): Holding => ({ symbol: 'US:A', short: false, name: '', kind: 'stock', currency: 'USD', point: 1, qty: '10', average: 90, cost: 900, ownCost: 900, price: 100, priceOn: '2026-12-15', traded: false, rate: 1, value: 1000, realised: 0, ownRealised: 0, income: 0, fees: 0, in: 900, out: 0, before: 1000, dayIn: 0, dayOut: 0, first: '', last: '', ...more });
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
  expect(rows[0]).toMatchObject({ value: 200 - 80, day: 10, open: 20 });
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
