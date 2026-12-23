import { expect, it } from 'vitest';
import { pointsOf } from './line';

it('draws from edge to edge, the highest close at the top', () => {
  expect(pointsOf([1, 3, 2], 100, 22)).toBe('0.0,21.0 50.0,1.0 100.0,11.0');
  expect(pointsOf([5, 5], 10, 20)).toBe('0.0,10.0 10.0,10.0');
});
