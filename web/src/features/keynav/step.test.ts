import { expect, it } from 'vitest';
import { step } from './step';

it('goes round in a ring, in both directions', () => {
  expect(['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].map((k) => step(k, 0, 3))).toEqual([1, 1, 2, 2, 0, 2]);
  expect([step('ArrowRight', 2, 3), step('ArrowLeft', -1, 3), step('ArrowRight', -1, 3)]).toEqual([0, 2, 0]);
});

it('leaves other keys and empty bars alone', () => {
  expect([step('Enter', 0, 3), step('ArrowRight', 0, 0), step('a', 0, 3)]).toEqual([null, null, null]);
});
