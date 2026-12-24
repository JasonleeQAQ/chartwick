import { expect, it } from 'vitest';
import { roundAsShown } from './legend-values';

it('rounds a value as it is read, but never a small one to another number', () => {
  expect(roundAsShown(61.396612, 2)).toBe(61.4);
  expect(roundAsShown(22_753_120.4, 0)).toBe(22_753_120);
  expect(roundAsShown(-0.0012346, 2)).toBe(-0.001235);
  expect(roundAsShown(0, 2)).toBe(0);
});
