import { describe, expect, it } from 'vitest';
import type { Bar } from '../../net/types';
import { idleMs, speedTest } from '../../testing/speed';
import { ChartData, type DisplayBar, type Transform, type TransformContext } from '../data';
import { chooseSize, wilderAtr } from './box';
import { kagi, type KagiBar } from './kagi';
import { lineBreak } from './line-break';
import { pointFigure, type ColumnBar } from './point-figure';
import { range } from './range';
import { renko, type RenkoOptions } from './renko';

const ctx: TransformContext = { tickSize: 1, atr: () => 1, fresh: true, session: () => 0 };
const at = (i: number): number => 1000 + i * 60;
const closes = (...c: number[]): Bar[] =>
  c.map((close, i) => ({ time: at(i), open: close, high: close, low: close, close, volume: 10 }));
const ohlc = (...rows: Array<[number, number, number, number, number?]>): Bar[] =>
  rows.map(([open, high, low, close, volume = 10], i) => ({ time: at(i), open, high, low, close, volume }));
const oc = (bars: DisplayBar[]) => bars.map((b) => [b.open, b.close]);
const size = { length: 14, percent: 1, size: 10 } as const;
const plain: RenkoOptions = { ...size, method: 'fixed', source: 'close', wicks: false, projection: false };

describe('renko', () => {
  it('makes bricks of whole boxes; a turn needs two', () => {
    // 100 → 125: two up. 111: one box back only, nothing. 99: two boxes under the last brick's end 120.
    const out = renko(plain)(closes(100, 125, 111, 99, 90), ctx);
    expect(oc(out)).toEqual([
      [100, 110],
      [110, 120],
      [110, 100],
      [100, 90],
    ]);
    // Two bricks of one bar: its own second and the next.
    expect(out.map((b) => b.time)).toEqual([at(0), at(1), at(1) + 1, at(3)]);
    expect(out.map((b) => [b.srcFrom, b.srcTo])).toEqual([
      [at(0), at(1)],
      [at(1), at(1)],
      [at(1), at(3)],
      [at(3), at(4)],
    ]);
    expect(out.map((b) => b.volume)).toEqual([10, 10, 20, 10]);
  });

  it('shows how far price went against a brick', () => {
    const out = renko({ ...plain, wicks: true })(closes(100, 110, 104, 120), ctx);
    expect(out.map((b) => [b.open, b.low, b.close, b.high])).toEqual([
      [100, 100, 110, 110],
      [110, 104, 120, 120],
    ]);
  });

  it('counts highs and lows with source ohlc', () => {
    const bars = ohlc([100, 100, 100, 100], [100, 121, 99, 105]);
    expect(oc(renko(plain)(bars, ctx))).toHaveLength(1); // nothing finished by closes: the forming brick is shown
    expect(oc(renko({ ...plain, source: 'ohlc' })(bars, ctx))).toEqual([
      [100, 110],
      [110, 120],
    ]);
  });

  it('ends with a forming brick at the current price', () => {
    const out = renko({ ...plain, projection: true })(closes(100, 110, 117), ctx);
    expect(out.at(-1)).toMatchObject({ open: 110, close: 117, ghost: true, time: at(1), srcTo: at(2) });
  });

  it('takes the size from the last closed bars', () => {
    const src = ohlc([10, 12, 10, 11], [11, 15, 11, 14], [14, 90, 14, 80]);
    // True ranges 2 and 4; the open bar does not count.
    expect(wilderAtr(src, 14, 2)).toBe(3);
    expect(chooseSize({ ...size, method: 'atr' }, src, 1, 0)).toBe(3);
    expect(chooseSize({ ...size, method: 'percent', percent: 50 }, src, 1, 0)).toBe(7);
    expect(chooseSize({ ...size, method: 'fixed', size: 0.2 }, src, 0.5, 0)).toBe(0.5);
  });
});

describe('line break', () => {
  it('needs a close beyond the last three lines to turn', () => {
    const out = lineBreak({ lines: 3, projection: false })(closes(10, 12, 11, 14, 16, 13, 9, 10, 8), ctx);
    // Lines 10-12, 12-14, 14-16. 13 stays inside. 9 is under 10: a line from 14 down.
    expect(oc(out)).toEqual([
      [10, 12],
      [12, 14],
      [14, 16],
      [14, 9],
      [9, 8],
    ]);
    expect(out[3].volume).toBe(20);
  });

  it('turns more easily with fewer lines', () => {
    const out = lineBreak({ lines: 1, projection: true })(closes(10, 12, 14, 11), ctx);
    expect(oc(out)).toEqual([
      [10, 12],
      [12, 14],
      [12, 11],
      [11, 11],
    ]);
  });
});

describe('kagi', () => {
  it('turns by the reversal amount and changes thickness at shoulders and waists', () => {
    const out = kagi({ ...size, method: 'fixed', size: 4 })(closes(10, 15, 13, 18, 14, 12, 17, 20, 11), ctx) as KagiBar[];
    expect(out.map((b) => [b.open, b.close, b.yang, b.flip])).toEqual([
      [10, 18, true, undefined], // up; 13 is only 2 back... below the amount
      [18, 12, true, undefined], // no waist yet
      [12, 20, true, undefined],
      [20, 11, true, 12], // passes the waist 12: thin from there
    ]);
    expect(out.at(-1)?.last).toBe(11);
  });

  it('becomes thick above the last shoulder', () => {
    const out = kagi({ ...size, method: 'fixed', size: 4 })(closes(20, 10, 15, 9, 16), ctx) as KagiBar[];
    expect(out.map((b) => [b.open, b.close, b.yang, b.flip])).toEqual([
      [20, 10, false, undefined],
      [10, 15, false, undefined],
      [15, 9, false, undefined],
      [9, 16, false, 15],
    ]);
  });

  it('measures a percentage from the extreme', () => {
    const o = { ...size, method: 'percent', percent: 10 } as const;
    expect(oc(kagi(o)(closes(100, 200, 181), ctx))).toEqual([[100, 200]]);
    expect(oc(kagi(o)(closes(100, 200, 180), ctx))).toEqual([
      [100, 200],
      [200, 180],
    ]);
  });
});

describe('point & figure', () => {
  const o = { ...size, method: 'fixed', source: 'close', reversal: 3, oneStepBack: false } as const;
  const cols = (bars: DisplayBar[]) => (bars as ColumnBar[]).map((b) => [b.up ? 'X' : 'O', b.from, b.to]);

  it('fills whole boxes and turns after three', () => {
    // 100 → 139: X at 10…13. 111 needs box 12, 11, 10 → only 11.1: up to box 12 (two boxes). 100: boxes 12, 11, 10.
    const out = pointFigure(o)(closes(100, 139, 111, 100, 95, 131), ctx);
    expect(cols(out)).toEqual([
      ['X', 10, 13],
      ['O', 10, 12],
      ['X', 11, 13],
    ]);
    expect(out.map((b) => [b.open, b.close])).toEqual([
      [100, 130],
      [120, 100],
      [110, 130],
    ]);
  });

  it('looks at the high first, at the low only when the column did not grow', () => {
    const bars = ohlc([100, 100, 100, 100], [100, 130, 100, 130], [130, 141, 90, 95], [95, 140, 90, 95]);
    expect(cols(pointFigure({ ...o, source: 'hl' })(bars, ctx))).toEqual([
      ['X', 10, 14],
      ['O', 9, 13],
    ]);
  });

  it('takes a turn into a single box with one step back', () => {
    const bars = closes(100, 120, 110, 120, 100);
    expect(cols(pointFigure({ ...o, reversal: 1 })(bars, ctx))).toEqual([
      ['X', 10, 12],
      ['O', 11, 11],
      ['X', 12, 12],
      ['O', 10, 11],
    ]);
    const back = pointFigure({ ...o, reversal: 1, oneStepBack: true })(bars, ctx) as ColumnBar[];
    expect(cols(back)).toEqual([
      ['X', 10, 12],
      ['X', 11, 12],
      ['O', 10, 11],
    ]);
    expect(back[1].back).toBe(true);
  });
});

describe('range bars', () => {
  const o = { method: 'ticks', length: 14, ticks: 10, phantom: false } as const;
  const rows = (bars: DisplayBar[]) => bars.map((b) => [b.open, b.high, b.low, b.close]);

  it('cuts the path open, low, high, close into equal ranges', () => {
    const out = range(o)(ohlc([100, 112, 98, 110, 30]), ctx);
    // 100 → 98 → 108 closes the first; 108 → 112, back to 110 is still forming.
    expect(rows(out)).toEqual([
      [100, 108, 98, 108],
      [108, 112, 108, 110],
    ]);
    expect(out.map((b) => b.volume)).toEqual([15, 15]);
  });

  it('jumps over a gap, or fills it with phantom bars', () => {
    const bars = ohlc([100, 104, 100, 104], [130, 133, 130, 133]);
    expect(rows(range(o)(bars, ctx))).toEqual([
      [100, 110, 100, 110],
      [130, 133, 130, 133],
    ]);
    expect(rows(range({ ...o, phantom: true })(bars, ctx))).toEqual([
      [100, 110, 100, 110],
      [110, 120, 110, 120],
      [120, 130, 120, 130],
      [130, 133, 130, 133],
    ]);
  });

  it('begins anew with each trading day', () => {
    const bars = ohlc([100, 104, 100, 104], [104, 106, 104, 106]);
    const out = range(o)(bars, { ...ctx, session: (s) => (s >= at(1) ? 2 : 1) });
    expect(rows(out)).toEqual([
      [100, 104, 100, 104],
      [104, 106, 104, 106],
    ]);
    expect(out.map((b) => [b.srcFrom, b.srcTo, b.volume])).toEqual([
      [at(0), at(0), 10],
      [at(1), at(1), 10],
    ]);
  });
});

// --- Properties on random bars ---------------------------------------------------------------

function random(n: number, seed: number): Bar[] {
  let x = seed;
  const next = (): number => ((x = (x * 48271) % 2147483647) / 2147483647);
  let price = 100;
  return Array.from({ length: n }, (_, i) => {
    const open = Math.max(1, price + (next() < 0.03 ? (next() - 0.5) * 12 : 0));
    const close = Math.max(1, open + (next() - 0.5) * 3);
    price = close;
    const tick = (v: number): number => Math.round(v * 100) / 100;
    return {
      time: 1_700_000_000 + i * 60,
      open: tick(open),
      close: tick(close),
      high: tick(Math.max(open, close) + next()),
      low: tick(Math.min(open, close) - next()),
      volume: Math.round(next() * 1000),
    };
  });
}

const fixed = { method: 'fixed', length: 14, size: 1.3, percent: 1 } as const;
const day = (sec: number): number => Math.floor(sec / 86_400);
const ALL: Record<string, () => Transform> = {
  renko: () => renko({ ...fixed, source: 'close', wicks: true, projection: true }),
  'renko ohlc': () => renko({ ...fixed, source: 'ohlc', wicks: true, projection: false }),
  'line break': () => lineBreak({ lines: 3, projection: true }),
  'line break plain': () => lineBreak({ lines: 2, projection: false }),
  kagi: () => kagi(fixed),
  'kagi percent': () => kagi({ ...fixed, method: 'percent' }),
  'point & figure': () => pointFigure({ ...fixed, source: 'close', reversal: 3, oneStepBack: false }),
  'point & figure hl': () => pointFigure({ ...fixed, source: 'hl', reversal: 1, oneStepBack: true }),
  range: () => range({ method: 'ticks', length: 14, ticks: 150, phantom: false }),
  'range phantom': () => range({ method: 'ticks', length: 14, ticks: 150, phantom: true }),
};
const real: TransformContext = { tickSize: 0.01, atr: () => 1, fresh: true, session: day };

describe.each(Object.entries(ALL))('%s on 2,000 random bars', (name, make) => {
  const src = random(2000, 7);
  const full = make()(src, real);

  it('has ascending unique times and sound prices', () => {
    expect(full.length).toBeGreaterThan(20);
    full.forEach((b, i) => {
      if (i > 0) expect(b.time).toBeGreaterThan(full[i - 1].time);
      expect(b.high).toBeGreaterThanOrEqual(Math.max(b.open, b.close));
      expect(b.low).toBeLessThanOrEqual(Math.min(b.open, b.close));
      expect(b.time).toBeGreaterThanOrEqual(b.srcFrom);
    });
  });

  it('covers every source bar, and all of the volume', () => {
    expect(full[0].srcFrom).toBe(src[0].time);
    expect(full.at(-1)?.srcTo).toBe(src.at(-1)?.time);
    for (let i = 1; i < full.length; i++) {
      // No source bar lies between two elements.
      expect(full[i].srcFrom - full[i - 1].srcTo).toBeLessThanOrEqual(60);
      expect(full[i].srcFrom).toBeGreaterThanOrEqual(full[i - 1].srcFrom);
    }
    const sum = (l: Array<{ volume: number }>): number => l.reduce((s, b) => s + b.volume, 0);
    if (name.includes('plain') || name === 'renko ohlc') expect(sum(full)).toBeLessThanOrEqual(sum(src) + 1e-6);
    else expect(sum(full)).toBeCloseTo(sum(src), 4);
  });

  it('gives the same with live ticks as from a full run', () => {
    const live = make();
    let bars = src.slice(0, 1500);
    live(bars, real);
    for (let i = 1500; i < src.length; i++) {
      const b = src[i];
      const mid = (b.high + b.low) / 2;
      // The bar opens, moves about, and becomes what it was.
      for (const t of [
        { ...b, high: b.open, low: b.open, close: b.open, volume: 0 },
        { ...b, close: b.high, volume: b.volume / 2 },
        { ...b, close: mid },
        b,
      ]) {
        bars = bars.slice(0, i);
        bars.push(t);
        const out = live(bars, { ...real, fresh: false });
        if (t === b && i % 50 === 0) expect(out).toEqual(make()(bars, real));
      }
    }
    expect(live(bars, { ...real, fresh: false })).toEqual(full);
  });

  it('does not change what was shown when older bars come in front', () => {
    const data = new ChartData();
    data.sessionOf = day;
    data.setTickSize(0.01);
    data.setTransform(make());
    data.setAll(src.slice(1000), { more: true });
    const old = data.bars.slice(-20);
    const count = data.bars.length;
    const added = data.prepend(src.slice(0, 1000), false);
    expect(data.bars.slice(-20)).toEqual(old);
    expect(data.bars.length - count).toBe(added);
    expect(data.axis.every((t, i) => i === 0 || t > data.axis[i - 1])).toBe(true);
  });
});

it('keeps an automatic box while bars come in', () => {
  const src = random(600, 3);
  const t = renko({ ...fixed, method: 'atr', source: 'close', wicks: true, projection: true });
  const before = t(src.slice(0, 500), real);
  const box = t.detail?.();
  const after = t(src, { ...real, fresh: false });
  expect(t.detail?.()).toBe(box);
  const closed = before.filter((b) => !b.ghost).length;
  expect(after.slice(0, closed - 5)).toEqual(before.slice(0, closed - 5));
  t(src, real);
  expect(t.detail?.()).not.toBe('');
});

it.each(Object.entries(ALL))('%s is fast enough', speedTest, async (_name, make) => {
  const src = random(20_000, 11);
  make()(random(5000, 5), real); // warm up
  expect(await idleMs(15, () => make()(src, real))).toBeLessThan(30);
  const data = new ChartData();
  data.sessionOf = day;
  data.setTickSize(0.01);
  data.setTransform(make());
  data.setAll(src, { more: false });
  const last = src[src.length - 1];
  let n = 0;
  expect(await idleMs(20, () => data.applyLive({ ...last, close: last.close + (n++ % 3) * 0.01 }))).toBeLessThan(1);
});
