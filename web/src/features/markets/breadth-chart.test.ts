import { describe, expect, it } from 'vitest';
import { monthStarts, runs } from './breadth-chart';

describe('the course of the breadth', () => {
  it('breaks a line where nothing is known', () => {
    expect(runs([null, null, 1, 2, null, 0, 4])).toEqual([
      [[2, 1], [3, 2]],
      [[5, 0], [6, 4]],
    ]);
    expect(runs([null])).toEqual([]);
  });
  it('names a month at its first session', () => {
    expect(monthStarts(['2026-10-30', '2026-11-02', '2026-11-03', '2026-12-01'])).toEqual([1, 3]);
    expect(monthStarts([])).toEqual([]);
  });
});
