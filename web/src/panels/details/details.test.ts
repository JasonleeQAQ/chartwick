// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { SeasonYear } from './api';
import { percent } from './block';
import { priceNow } from './price';
import { gradeOf } from './rating';
import { MONTH_STARTS, valueAt } from './seasons';
import { readDetails } from './settings';
import { steps } from './svg';

describe('details of a symbol', () => {
  it('names a rating; the limits belong to the milder side', () => {
    expect([-1, -0.51, -0.5, -0.11, -0.1, 0, 0.1, 0.11, 0.5, 0.51, 1].map(gradeOf)).toEqual([
      'strongSell', 'strongSell', 'sell', 'sell', 'neutral', 'neutral', 'neutral', 'buy', 'buy', 'strongBuy', 'strongBuy',
    ]);
  });

  it('reads a year at any day', () => {
    const y: SeasonYear = { year: 2026, months: [], total: 3, days: [[2, 1], [5, -2], [9, 3]] };
    expect([1, 2, 4, 5, 8, 9, 15].map((d) => valueAt(y, d))).toEqual([0, 1, 1, -2, -2, 3, 3]);
    expect(valueAt(y, 40)).toBeUndefined();
    expect(valueAt({ ...y, days: [] }, 3)).toBeUndefined();
  });

  it('counts the months as in a leap year', () => {
    expect(MONTH_STARTS.slice(0, 4)).toEqual([1, 32, 61, 92]);
    expect(MONTH_STARTS).toHaveLength(12);
  });

  it('cuts an axis at round numbers', () => {
    expect(steps(-13, 42, 4)).toEqual([0, 20, 40]);
    expect(steps(-1.2, 1.1, 4)).toEqual([-1, 0, 1]);
    expect(steps(2, 2, 4)).toEqual([2]);
  });

  it('takes the live price, else the last close', () => {
    const stats = { day: { close: 10, before: 8 } } as unknown as Parameters<typeof priceNow>[1];
    expect(priceNow({ symbol: 'A', last: 12, open: 9, chg: 0.3 } as Parameters<typeof priceNow>[0], stats)).toEqual({ last: 12, before: 9 });
    expect(priceNow(undefined, stats)).toEqual({ last: 10, before: 8 });
    expect(priceNow(undefined, undefined)).toBeNull();
  });

  it('takes stored settings of any shape', () => {
    expect(readDetails(undefined)).toEqual({ hidden: [], tf: '1D', votes: false, growth: false, open: [], sheet: 'overview', seasons: 'chart', years: [0, 1, 2, 3], reports: 'quarters', dividends: 'payments', axis: 'segment', measure: 'revenue', share: false });
    expect(readDetails({ hidden: ['risk', 'x'], tf: '7m', votes: 1, seasons: 'table', years: [1, 99, 'a'], axis: 'planet', measure: 'profit' })).toMatchObject({ hidden: ['risk'], tf: '1D', votes: false, seasons: 'table', years: [1], axis: 'segment', measure: 'profit' });
  });

  it('writes percent with a sign', () => {
    expect([1.005, -2, 0].map((v) => percent(v))).toEqual(['+1.00%', '-2.00%', '0.00%']);
  });
});
