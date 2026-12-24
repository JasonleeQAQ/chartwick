import { describe, expect, it } from 'vitest';
import { idleMs, speedTest } from '../../testing/speed';
import { avwapBand, computeAvwap } from './avwap';
import { computeProfile, developing, fullestRow, gridOf, niceStep, valueArea, type ProfileBar } from './engine';
import { computeFootprint, finishFootprint } from './footprint';
import { calendarOf, sessionKey, tradingDay } from './sessions';
import { minuteOfDay, splitBy } from './split';
import { density, finestInterval } from './source';
import { blockLetter, computeTpo, toBlocks } from './tpo';

const bar = (time: number, open: number, high: number, low: number, close: number, volume: number, buy?: number): ProfileBar => ({
  time,
  open,
  high,
  low,
  close,
  volume,
  ...(buy === undefined ? {} : { buy }),
});

/** Same random bars every run */
function randomBars(n: number, seed = 7): ProfileBar[] {
  let s = seed;
  const rnd = (): number => (s = (s * 16807) % 2147483647) / 2147483647;
  let price = 100;
  return Array.from({ length: n }, (_, i) => {
    const open = price;
    const close = Math.max(1, open + (rnd() - 0.5) * 2);
    price = close;
    return bar(i * 60, open, Math.max(open, close) + rnd(), Math.min(open, close) - rnd() * 0.9, close, Math.round(rnd() * 1000));
  });
}

describe('value area', () => {
  it('grows towards the fuller neighbour until the share is reached', () => {
    // 100 in all, 70 wanted: 30 (row 3) +20 (row 2) =50, +15 (row 4) =65, +12 (row 1) =77.
    expect(valueArea([8, 12, 20, 30, 15, 10, 5], 3, 100, 70)).toEqual([1, 4]);
  });
  it('takes the nearer of equal neighbours, then the upper', () => {
    // Both neighbours are 10 and equally near: up first. Then row 4 is two away and row 2 one: down.
    expect(valueArea([0, 10, 10, 40, 10, 10, 0], 3, 80, 62)).toEqual([3, 4]);
    expect(valueArea([0, 10, 10, 40, 10, 10, 0], 3, 80, 75)).toEqual([2, 4]);
  });
  it('stops at the ends and handles 0 and 100 %', () => {
    expect(valueArea([50, 1, 1], 0, 52, 100)).toEqual([0, 2]);
    expect(valueArea([50, 1, 1], 0, 52, 0)).toEqual([0, 0]);
  });
  it('chooses the fullest row, among equals the one nearest to the middle, then the upper', () => {
    expect(fullestRow([5, 1, 5, 1, 1])).toBe(2);
    expect(fullestRow([1, 5, 1, 5, 1])).toBe(3);
  });
});

describe('volume profile', () => {
  it('spreads volume over the range of a bar and splits it by direction', () => {
    const p = computeProfile([bar(0, 10, 14, 10, 14, 400), bar(60, 12, 12, 11, 11, 60)], { rowSize: 1 });
    expect(p?.rows).toEqual([
      { low: 10, high: 11, up: 100, down: 0 },
      { low: 11, high: 12, up: 100, down: 60 },
      { low: 12, high: 13, up: 100, down: 0 },
      { low: 13, high: 14, up: 100, down: 0 },
    ]);
    expect(p).toMatchObject({ total: 460, up: 400, down: 60, max: 160, pocRow: 1, poc: 11.5 });
    // 322 wanted: 160, then 100 above (tie of 100 and 100, up first), then 100 below.
    expect([p?.val, p?.vah]).toEqual([10, 13]);
  });
  it('cuts the range into a number of rows', () => {
    const p = computeProfile([bar(0, 0, 10, 0, 10, 100)], { rows: 4 });
    expect(p?.rows.map((r) => [r.low, r.high, r.up])).toEqual([
      [0, 2.5, 25],
      [2.5, 5, 25],
      [5, 7.5, 25],
      [7.5, 10, 25],
    ]);
  });
  it('uses what was bought where the source tells', () => {
    const p = computeProfile([bar(0, 1, 2, 1, 1, 100, 75)], { rowSize: 1 });
    expect(p?.rows[0]).toMatchObject({ up: 75, down: 25 });
  });
  it('gives nothing without volume or bars, and one row for one price', () => {
    expect(computeProfile([])).toBeNull();
    expect(computeProfile([bar(0, 1, 2, 1, 2, 0)])).toBeNull();
    expect(computeProfile([bar(0, 5, 5, 5, 5, 9)])).toMatchObject({ total: 9, pocRow: 0, rows: { length: 1 } });
  });
  it('puts rows at multiples of the row size and bounds their number', () => {
    expect(gridOf(10.3, 11.1, { rowSize: 0.25 })).toEqual({ low: 10.25, step: 0.25, count: 4 });
    expect(gridOf(0, 100_000, { rowSize: 0.01 })?.count).toBeLessThanOrEqual(1001);
  });
  it('keeps all volume and holds its share in the value area, over random bars', () => {
    const bars = randomBars(2000);
    const sum = bars.reduce((s, b) => s + b.volume, 0);
    for (const o of [{ rows: 24 }, { rows: 1 }, { rows: 333 }, { rowSize: 0.05 }, { rowSize: 7 }]) {
      const p = computeProfile(bars, o);
      if (!p) throw new Error('no profile');
      const rows = p.rows.map((r) => r.up + r.down);
      expect(rows.reduce((a, b) => a + b, 0)).toBeCloseTo(sum, 3);
      expect(p.up + p.down).toBeCloseTo(sum, 3);
      expect(Math.max(...rows)).toBeCloseTo(p.max, 6);
      const area = rows.slice(p.valRow, p.vahRow + 1);
      expect(area.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(sum * 0.7 - 1e-6);
      expect(p.pocRow).toBeGreaterThanOrEqual(p.valRow);
      expect(p.pocRow).toBeLessThanOrEqual(p.vahRow);
    }
  });
  it('develops into the finished profile', () => {
    const bars = randomBars(300);
    const p = computeProfile(bars, { rows: 40 });
    const d = developing(bars, { rows: 40 }, 600);
    expect(d).toHaveLength(30);
    expect(d.at(-1)).toMatchObject({ poc: p?.poc, vah: p?.vah, val: p?.val });
  });
  it('is quick enough for every frame', speedTest, async () => {
    const bars = randomBars(6000);
    computeProfile(bars, { rows: 200 });
    expect(await idleMs(12, () => computeProfile(bars, { rows: 200 }))).toBeLessThan(15);
  });
  it('rounds a row size up to a usual number of ticks', () => {
    expect(niceStep(0.013, 0.01)).toBe(0.02);
    expect(niceStep(3.1, 0.25)).toBe(5);
    expect(niceStep(0.001, 0.01)).toBe(0.01);
    expect(niceStep(230, 0.01)).toBe(250);
  });
});

describe('market profile', () => {
  // Rows of 1: A 10–13, B 11–14, C 12–13, D 15–17 (rows 15 and 16 once, 14 not at all)
  const blocks = [bar(0, 10, 13, 10, 12, 1), bar(1800, 12, 14, 11, 13, 1), bar(3600, 13, 13, 12, 12, 1)];
  it('marks the blocks that touched each row', () => {
    const p = computeTpo(blocks, { rowSize: 1 });
    expect(p?.rows.map((r) => r.blocks.map(blockLetter).join(''))).toEqual(['A', 'AB', 'ABC', 'B']);
    // 70 % of 7 = 4.9: ABC 3, then AB 2 below → 5.
    expect(p).toMatchObject({ total: 7, poc: 12.5, val: 11, vah: 13, open: 10, close: 12, balance: { low: 10, high: 14 } });
    // B: higher high +1, higher low +1. C: lower high −1, higher low +1.
    expect(p?.rotation).toBe(2);
  });
  it('knows single prints from tails', () => {
    const p = computeTpo([bar(0, 10, 12, 10, 12, 1), bar(1, 10, 14, 10, 14, 1), bar(2, 13, 15, 13, 15, 1)], { rowSize: 1 });
    // 10–11, 11–12: AB; 12–13: B between fuller rows; 13–14: BC; 14–15: C at the top is a tail.
    expect(p?.rows.map((r) => r.single)).toEqual([false, false, true, false, false]);
  });
  it('joins bars into blocks counted from the first', () => {
    const b = toBlocks([bar(600, 1, 3, 1, 2, 5), bar(1500, 2, 4, 2, 4, 5), bar(2400, 4, 4, 0, 1, 5)], 30);
    expect(b).toEqual([bar(600, 1, 4, 1, 4, 10), bar(2400, 4, 4, 0, 1, 5)]);
  });
  it('goes on with small letters after Z', () => {
    expect([0, 25, 26, 51, 52].map(blockLetter).join('')).toBe('AZazA');
  });
});

describe('footprint', () => {
  it('compares diagonally and finds stacks', () => {
    const f = finishFootprint(
      [
        { price: 10, bought: 5, sold: 10 },
        { price: 11, bought: 31, sold: 10 },
        { price: 12, bought: 31, sold: 1 },
        { price: 13, bought: 4, sold: 2 },
      ],
      1,
      { imbalance: 300, stack: 3 },
    );
    // Bought 31 > 3×10, 31 > 3×10, 4 > 3×1. Sold: 10 against 31, 10 against 31, 1 against 4.
    expect(f.rows.map((r) => r.buyImbalance)).toEqual([false, true, true, true]);
    expect(f.rows.map((r) => r.sellImbalance)).toEqual([false, false, false, false]);
    expect(f.rows.map((r) => r.stacked)).toEqual([false, true, true, true]);
    expect(f).toMatchObject({ bought: 71, sold: 23, max: 41, maxSide: 31, pocRow: 1 });
  });
  it('takes exactly three times as much for no imbalance, as the alert does', () => {
    const at = (bought: number): boolean[] =>
      finishFootprint([{ price: 10, bought: 0, sold: 10 }, { price: 11, bought, sold: 0 }], 1, { imbalance: 300, stack: 3 }).rows.map((r) => r.buyImbalance);
    expect([at(30), at(30.1)]).toEqual([[false, false], [false, true]]);
  });
  it('sums smaller bars by their direction', () => {
    const f = computeFootprint([bar(0, 10, 12, 10, 12, 20), bar(1, 12, 12, 11, 11, 6)], { rowSize: 1 });
    expect(f?.rows.map((r) => [r.price, r.sold, r.bought])).toEqual([
      [10, 0, 10],
      [11, 6, 10],
    ]);
    expect(computeFootprint([bar(0, 1, 2, 1, 2, 0)], { rowSize: 1 })).toBeNull();
  });
});

describe('anchored VWAP', () => {
  const bars = [bar(0, 1, 1, 1, 1, 100), bar(60, 10, 10, 10, 10, 1), bar(120, 20, 20, 20, 20, 3), bar(180, 9, 9, 9, 9, 0)];
  it('weighs by volume from the anchor on', () => {
    const a = computeAvwap(bars, 30);
    expect(a.start).toBe(1);
    // (10 + 60) / 4 = 17.5; variance (1×7.5² + 3×2.5²) / 4 = 18.75
    expect(a.points[1]).toMatchObject({ time: 120, value: 17.5 });
    expect(a.points[1].dev).toBeCloseTo(Math.sqrt(18.75), 10);
    expect(a.points[2].value).toBe(17.5);
    expect(avwapBand(a.points[1], 2)).toBeCloseTo(17.5 + 2 * Math.sqrt(18.75), 10);
    expect(avwapBand(a.points[1], -10, 'percent')).toBeCloseTo(15.75, 10);
  });
  it('is an average of time without any volume, and empty after the last bar', () => {
    const a = computeAvwap(bars.map((b) => ({ ...b, volume: 0 })), 60);
    expect(a.timeOnly).toBe(true);
    expect(a.points.map((p) => p.value)).toEqual([10, 15, 13]);
    expect(computeAvwap(bars, 999)).toEqual({ start: -1, points: [], timeOnly: false });
  });
});

describe('sessions', () => {
  const at = (s: string): number => Date.parse(s) / 1000;
  it('begins a futures day in the evening and a stock day at midnight', () => {
    const cme = calendarOf({ kind: 'future', timezone: 'America/New_York' });
    // Sunday 18:00 New York (23:00 UTC in winter) is Monday's session.
    expect(tradingDay(at('2026-01-11T23:00:00Z'), cme)).toBe(at('2026-01-12T00:00:00Z') / 86_400);
    expect(tradingDay(at('2026-01-12T22:00:00Z'), cme)).toBe(at('2026-01-12T00:00:00Z') / 86_400);
    const us = calendarOf({ kind: 'stock', timezone: 'America/New_York' });
    expect(tradingDay(at('2026-01-13T01:00:00Z'), us)).toBe(at('2026-01-12T00:00:00Z') / 86_400);
    expect(minuteOfDay(at('2026-07-13T13:30:00Z'), us)).toBe(570);
  });
  it('counts weeks from Monday and joins months to quarters', () => {
    const utc = calendarOf(null);
    const key = (s: string, p: 'week' | 'month' | 'quarter' | 'year'): number => sessionKey(at(s), utc, p);
    expect(key('2026-01-11T23:00:00Z', 'week')).toBe(key('2026-01-05T00:00:00Z', 'week'));
    expect(key('2026-01-12T00:00:00Z', 'week')).toBe(key('2026-01-11T00:00:00Z', 'week') + 1);
    expect(key('2026-03-31T00:00:00Z', 'quarter')).toBe(key('2026-01-01T00:00:00Z', 'quarter'));
    expect(key('2026-04-01T00:00:00Z', 'quarter')).toBe(key('2026-03-31T00:00:00Z', 'quarter') + 1);
    expect(key('2026-12-31T00:00:00Z', 'year')).toBe(2026);
  });
  it('cuts bars into runs', () => {
    const l = splitBy([{ time: 1 }, { time: 2 }, { time: 11 }], (s) => Math.floor(s / 10));
    expect(l.map((x) => [x.key, x.from, x.to])).toEqual([
      [0, 0, 2],
      [1, 2, 3],
    ]);
  });
});

describe('choice of the finest interval', () => {
  const DAY = 86_400;
  it('keeps the number of bars bounded', () => {
    expect(finestInterval(DAY, density('crypto', undefined))).toBe('1m');
    expect(finestInterval(10 * DAY, density('crypto', undefined))).toBe('5m');
    expect(finestInterval(20 * DAY, density('stock', 'rth'))).toBe('1m');
    expect(finestInterval(20 * DAY, density('stock', 'eth'))).toBe('5m');
    expect(finestInterval(9000 * DAY, density('stock', 'rth'))).toBe('1D');
  });
});
