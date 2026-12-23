import { expect, it } from 'vitest';
import { below, less, monthsBefore, signed } from './model';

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
