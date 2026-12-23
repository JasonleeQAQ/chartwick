import { describe, expect, it } from 'vitest';
import type { PaperOrder } from '../paper/types';
import { bookOf, bucketOf, middleOf, ordersByRow, sizeText, stepsOf, tradable, usualStep } from './model';

describe('steps', () => {
  it('goes from the tick to a hundredth of the price', () => {
    expect(stepsOf(0.01, 100)).toEqual([0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1]);
    expect(stepsOf(1, 20)).toEqual([1]);
  });
  it('takes one that shows some orders and some prices', () => {
    expect(usualStep(0.01, 90_000)).toBe(2);
    expect(usualStep(0.01, 100)).toBe(0.01);
    expect(usualStep(0.00001, 0.21)).toBe(0.00001);
  });
});

describe('book', () => {
  it('has a row for each price, and knows how far it is told', () => {
    const b = bookOf({ type: 'depth', symbol: 'X', step: 0.1, bid: 99.95, ask: 100.02, bids: [[99.9, 2], [99.7, 1]], asks: [[100.1, 3]], low: 99.5 });
    expect(b?.bids.get(999)).toBe(2);
    expect(b?.asks.get(1001)).toBe(3);
    expect([b?.low, b?.high]).toEqual([995, Infinity]);
    expect(middleOf(b, undefined, 0.1)).toBe(1000);
  });
  it('is none while the server has none', () => {
    expect(bookOf({ type: 'depth', symbol: 'X', step: 0.1, state: 'wait' })).toBeNull();
    expect(middleOf(null, 12.34, 0.1)).toBe(123);
    expect(middleOf(null, undefined, 0.1)).toBeNull();
  });
});

describe('own orders', () => {
  const o = (id: string, over: Partial<PaperOrder>): PaperOrder => ({ id, symbol: 'X', side: 'buy', type: 'limit', qty: 1, tif: 'gtc', status: 'working', createdAt: 0, ...over });
  it('are in the row their price is put into, a stop at its stop', () => {
    const r = ordersByRow([o('a', { limit: 99.95 }), o('b', { limit: 99.9 }), o('c', { side: 'sell', type: 'stop', stop: 98.5 }), o('d', { type: 'stop_limit', stop: 101, limit: 102 }), o('e', { symbol: 'Y', limit: 99.9 })], 'X', 0.1);
    expect(r.buy.get(999)?.map((x) => x.id)).toEqual(['a', 'b']);
    expect(r.sell.get(985)?.map((x) => x.id)).toEqual(['c']);
    expect(r.buy.get(1010)?.map((x) => x.id)).toEqual(['d']);
    expect([...r.buy.values()].flat()).toHaveLength(3);
  });
  it('a price on a row stays in it despite fractions', () => {
    expect(bucketOf(0.3, 'buy', 0.1)).toBe(3);
    expect(bucketOf(0.7, 'sell', 0.1)).toBe(7);
  });
});

it('sizes are short', () => {
  expect([0.02144, 1.523, 834.2, 1234, 12_400, 3_210_000, 0.00001].map(sizeText)).toEqual(['0.0214', '1.52', '834', '1234', '12.4K', '3.21M', '<.0001']);
});

it('trades nothing while the chart goes to another symbol', () => {
  const chart = { symbol: 'ETHUSDT' };
  expect(tradable(chart, 'ETHUSDT')).toBe(chart);
  expect(tradable(chart, 'BTCUSDT')).toBeNull();
  expect(tradable(null, '')).toBeNull();
});
