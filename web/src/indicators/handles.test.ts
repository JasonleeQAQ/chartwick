import { describe, expect, it } from 'vitest';
import { markedBars } from './handles';

describe('markedBars', () => {
  it('keeps the same bars while the chart moves', () => {
    const a = markedBars(100, 300, 6);
    const b = markedBars(117, 317, 6);
    expect(a.length).toBeGreaterThan(8);
    expect(b.filter((i) => i <= 300)).toEqual(a.filter((i) => i >= 117));
  });
  it('leaves at least 90 pixels and marks no bar twice', () => {
    for (const spacing of [0.5, 1, 3, 6, 40, 200]) {
      const list = markedBars(0, 5000, spacing);
      expect((list[1] - list[0]) * spacing).toBeGreaterThanOrEqual(90);
      expect((list[1] - list[0]) * spacing).toBeLessThan(400);
    }
  });
  it('has none where nothing is in view', () => expect(markedBars(5, 4, 100)).toEqual([]));
});
