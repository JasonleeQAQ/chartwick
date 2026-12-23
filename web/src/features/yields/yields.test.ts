import { expect, it } from 'vitest';
import { readYields } from './countries';
import { below, less, monthsBefore, onTerms, signed, termsOf, together } from './model';

it('goes back whole months and stays in the month', () => {
  expect(monthsBefore('2026-12-16', 1)).toBe('2026-11-16');
  expect(monthsBefore('2026-03-31', 1)).toBe('2026-02-28');
  expect(monthsBefore('2026-01-05', 12)).toBe('2025-01-05');
});
it('takes differences in hundredths', () => {
  expect(less(4.1, 3.8)).toBe(0.3);
  expect(less(null, 3)).toBeNull();
  expect([0.3, -0.05, 0, null].map(signed)).toEqual(['+0.30', '−0.05', '0.00', '—']);
});
it('finds where it is below zero', () => {
  expect(below([1, -1, -2, 0, -1])).toEqual([{ from: 1, to: 2 }, { from: 4, to: 4 }]);
  expect(below([1, 2])).toEqual([]);
});
it('puts the terms of two countries in one row', () => {
  const all = termsOf(['1.5M', '3M', '2Y', '10Y'], ['1Y', '2Y', '15Y']);
  expect(all).toEqual(['1.5M', '3M', '1Y', '2Y', '10Y', '15Y']);
  expect(onTerms(all, ['1Y', '2Y', '15Y'], [1, null, 3])).toEqual([null, null, 1, null, null, 3]);
});
it('puts the days of two countries in one row; a holiday stays empty', () => {
  const x = { dates: ['2026-01-02', '2026-01-05'], a: [4, 4.1], b: [3, 3.1] };
  const y = { dates: ['2026-01-01', '2026-01-05', '2026-01-06'], a: [2, 2.1, 2.2], b: [1, 1.1, 1.2] };
  expect(together(x, y)).toEqual({ dates: ['2026-01-01', '2026-01-02', '2026-01-05', '2026-01-06'], a: [null, 4, 4.1, null], b: [null, 3, 3.1, null], c: [2, null, 2.1, 2.2], d: [1, null, 1.1, 1.2] });
  expect(together(x, null)).toMatchObject({ dates: x.dates, a: x.a, c: [null, null] });
  expect(below([null, -1, null])).toEqual([{ from: 1, to: 1 }]);
});
it('reads what is stored with care', () => {
  expect(readYields(undefined)).toEqual({ country: 'US', with: '' });
  expect(readYields({ country: 'DE', with: 'JP' })).toEqual({ country: 'DE', with: 'JP' });
  expect(readYields({ country: 'XX', with: 'US' })).toEqual({ country: 'US', with: '' });
});
