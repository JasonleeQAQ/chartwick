import { describe, expect, it } from 'vitest';
import { labelWidth, spread } from './axis-labels';

const w = (n: number, one = 40): number[] => Array.from({ length: n }, () => one);

describe('labels beside each other', () => {
  it('stay where they are while there is room', () => {
    expect(spread([300, 100, 200], w(3), 500)).toEqual([300, 100, 200]);
  });

  it('move apart by the same way, in the order they had', () => {
    expect(spread([110, 100], w(2), 500, 0)).toEqual([125, 85]);
    expect(spread([100, 100, 100], w(3), 500, 0)).toEqual([60, 100, 140]);
  });

  it('take along those they would then touch', () => {
    const at = spread([100, 105, 150], w(3), 500, 0);
    expect([at[1] - at[0], at[2] - at[1]]).toEqual([40, 40]);
    expect(at.reduce((a, b) => a + b) / 3).toBeCloseTo(355 / 3);
  });

  it('stay on the axis', () => {
    expect(spread([2, 4], w(2), 500, 0)).toEqual([20, 60]);
    expect(spread([498, 499], w(2), 500, 0)).toEqual([440, 480]);
    expect(spread([10, 20, 30], w(3), 100, 0), 'no room for all').toEqual([20, 60, 100]);
    expect(spread([], [], 100)).toEqual([]);
  });

  it('knows how wide the chart draws one', () => {
    expect(labelWidth(60.4, 12)).toBe(78);
  });
});
