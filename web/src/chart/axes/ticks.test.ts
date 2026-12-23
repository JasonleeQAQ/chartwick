import { describe, expect, it } from 'vitest';
import { baseOf, niceStep, stretched, ticksOf, type Reading } from './ticks';

/** A scale of `height` pixels from `high` at the top to `low`. */
const linear = (high: number, low: number, height: number, digits = 2): Reading => ({
  height,
  at: (y) => high - ((high - low) * y) / height,
  y: (v) => ((high - v) / (high - low)) * height,
  text: (v) => v.toFixed(digits),
});
const log = (high: number, low: number, height: number): Reading => ({
  height,
  at: (y) => high * (low / high) ** (y / height),
  y: (v) => (Math.log(v / high) / Math.log(low / high)) * height,
  text: (v) => String(Number(v.toPrecision(6))),
});

describe('numbers of a further axis', () => {
  it('are round, evenly spaced and not too close', () => {
    expect([0.03, 0.05, 1.2, 7, 40, 99].map(niceStep)).toEqual([0.05, 0.05, 2, 10, 50, 100]);
    const t = ticksOf(linear(110, 90, 400), 38);
    expect(t.map((x) => x.text)).toEqual(['108.00', '106.00', '104.00', '102.00', '100.00', '98.00', '96.00', '94.00', '92.00']);
    expect(t.every((x, i) => i === 0 || x.y - t[i - 1].y >= 38)).toBe(true);
  });

  it('go the other way on an inverted scale, and past zero', () => {
    expect(ticksOf(linear(-3, 3, 200, 0), 38).map((x) => x.text)).toEqual(['-2', '0', '2']);
  });

  it('do not say the same twice where the digits are too few', () => {
    expect(ticksOf(linear(1.002, 1, 400), 38).map((x) => x.text)).toEqual(['1.00']);
  });

  it('grow with the price on a logarithmic scale', () => {
    const t = ticksOf(log(1000, 10, 400), 38, true);
    const v = t.map((x) => Number(x.text));
    expect(v[0]).toBeGreaterThan(600);
    expect(v.at(-1)).toBeLessThan(20);
    expect(v.every((x, i) => i === 0 || (x < v[i - 1] && t[i].y - t[i - 1].y >= 30))).toBe(true);
    expect(v.every((x) => /^[1-9]\d?0*$/.test(String(x)))).toBe(true);
  });

  it('are none on a scale without a range', () => {
    expect(ticksOf(linear(5, 5, 400), 38)).toEqual([]);
    expect(ticksOf({ ...linear(5, 1, 400), at: () => null }, 38)).toEqual([]);
  });
});

describe('a further scale', () => {
  it('stretches around its middle, and no further than ten times at once', () => {
    expect(stretched({ from: 90, to: 110 }, 400, 200, 200)).toEqual({ from: 90, to: 110 });
    const down = stretched({ from: 90, to: 110 }, 400, 200, 300);
    expect(down.to - down.from).toBeGreaterThan(20);
    expect((down.to + down.from) / 2).toBeCloseTo(100);
    const up = stretched({ from: 90, to: 110 }, 400, 200, 100);
    expect(up.to - up.from).toBeLessThan(20);
  });

  it('tells from what price its percentages count', () => {
    // From −10 % to +20 % between 180 and 240: from 200.
    expect(baseOf('percent', { from: -10, to: 20 }, { from: 180, to: 240 })).toBeCloseTo(200);
    expect(baseOf('indexed', { from: 90, to: 120 }, { from: 180, to: 240 })).toBeCloseTo(200);
    expect(baseOf('normal', { from: 1, to: 2 }, { from: 1, to: 2 })).toBeNull();
    expect(baseOf('percent', { from: 1, to: 1 }, { from: 1, to: 2 })).toBeNull();
  });
});
