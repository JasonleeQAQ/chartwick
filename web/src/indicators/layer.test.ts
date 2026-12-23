import { describe, expect, it } from 'vitest';
import type { DisplayBar } from '../chart/data';
import { finder } from './layer';

/** Bars as each chart type makes them: one for each source bar, several of one (Renko), one of several (range), and times without any. */
function chart(): { bars: DisplayBar[]; indexOfSource: (t: number) => number | undefined } {
  const spans = [[10, 10], [20, 20], [20, 20], [20, 20], [30, 50], [60, 60], [90, 90], [90, 120], [130, 130]];
  const bars = spans.map(([srcFrom, srcTo], i) => ({ time: srcFrom + (i % 3) / 10, open: 1, high: 1, low: 1, close: 1, srcFrom, srcTo }) as DisplayBar);
  return {
    bars,
    indexOfSource: (t) => {
      const i = bars.filter((b) => b.srcFrom <= t).length - 1;
      return i >= 0 && bars[i].srcTo >= t ? i : undefined;
    },
  };
}

describe('places of source times', () => {
  const times = Array.from({ length: 29 }, (_, i) => i * 5);
  it('are those of the data, asked for in order, backwards and at random', () => {
    const data = chart();
    const orders = [times, [...times].reverse(), times.map((_, i) => times[(i * 11) % times.length]), times.flatMap((t) => [t, t, 130, t])];
    for (const order of orders) {
      const find = finder(data);
      expect(order.map(find)).toEqual(order.map(data.indexOfSource));
    }
  });
});
