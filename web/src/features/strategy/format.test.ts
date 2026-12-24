import { expect, it } from 'vitest';
import { count, ratio } from './format';

it('a figure rounded to nothing has no minus', () => {
  expect([ratio(-0.004, 2), ratio(-0.006, 2), ratio(0, 2), ratio(-1234.5, 1), count(-0.2), count(-3)]).toEqual(['0.00', '−0.01', '0.00', '−1,234.5', '0', '−3']);
});
