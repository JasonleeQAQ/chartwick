import { describe, expect, it, vi } from 'vitest';
import type { ChartController } from '../chart/controller';
import { setLang } from '../core/i18n';
import type { Bar } from '../net/types';
import type { GeoCtx } from './context';
import { midway } from './edit';
import { DrawingHistory } from './older-bars';
import { DAY, mockCtx, T0 } from './mock-context';
import type { Anchor, Drawing } from './model';
import { tool, type ToolDef } from './registry';
import type { Shape, TextShape } from './shapes';
import './messages';
import './more-messages';
import './tools';
import { angleDeg } from './tools/lines';
import { regression } from './tools/channels';
import { forkBase } from './tools/channels';
import { rangeStats } from './tools/measure';
import { positionState } from './tools/position';
import { vwap } from './tools/volume';

/** Every figure a drawing shows, against the same worked out in another way. */
setLang('en');
const at = (bar: number, p: number): Anchor => ({ t: T0 + bar * DAY, p });
const make = (id: string, points: Anchor[], style: Drawing['style'] = {}, more: Partial<Drawing> = {}): Drawing => ({ id: 'x', tool: id, pane: 'main', points, style, z: 0, createdAt: 0, ...more });
const def = (id: string): ToolDef => tool(id) as ToolDef;
const texts = (shapes: Shape[]): string[] => shapes.filter((s): s is TextShape => s.k === 'text').map((s) => s.text);
/** The same prices every time, and none of them round */
function random(seed: number): () => number {
  let x = seed;
  return () => (x = (x * 48271) % 2147483647) / 2147483647;
}
function walk(n: number): Bar[] {
  const r = random(7);
  let close = 137.31;
  return Array.from({ length: n }, (_, i) => {
    const open = close;
    close = Math.max(1, open + (r() - 0.48) * 4);
    return { time: T0 + i * DAY, open, high: Math.max(open, close) + r(), low: Math.min(open, close) - r(), close, volume: i % 11 === 3 ? 0 : Math.round(r() * 1e6) };
  });
}

describe('figures against a second calculation', () => {
  it('regression: no other line lies closer, and R and the deviation follow from their definitions', () => {
    const y = walk(83).map((b) => b.close);
    const fit = regression(y);
    if (!fit) throw new Error('no line');
    const n = y.length;
    const off = (from: number, to: number): number => y.reduce((sum, v, i) => sum + (v - from - ((to - from) * i) / (n - 1)) ** 2, 0);
    const best = off(fit.from, fit.to);
    for (const [a, b] of [[1e-3, 0], [-1e-3, 0], [0, 1e-3], [0, -1e-3], [1e-3, -1e-3], [-1e-3, 1e-3]]) expect(off(fit.from + a, fit.to + b)).toBeGreaterThan(best);
    expect(fit.deviation).toBeCloseTo(Math.sqrt(best / n), 9);
    const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / v.length;
    const x = y.map((_, i) => i);
    const cov = mean(x.map((v, i) => (v - mean(x)) * (y[i] - mean(y))));
    const sd = (v: number[]): number => Math.sqrt(mean(v.map((q) => (q - mean(v)) ** 2)));
    expect(fit.r).toBeCloseTo(cov / (sd(x) * sd(y)), 9);
  });

  it('anchored VWAP: sums from the anchor on, its deviation by the squares of the prices', () => {
    const bars = walk(300);
    const v = vwap(bars, 41, 'hlc3');
    for (const i of [0, 1, 17, 258]) {
      const part = bars.slice(41, 41 + i + 1);
      const price = (b: Bar): number => (b.high + b.low + b.close) / 3;
      const vol = part.reduce((s, b) => s + b.volume, 0);
      const mean = part.reduce((s, b) => s + price(b) * b.volume, 0) / vol;
      const square = part.reduce((s, b) => s + price(b) ** 2 * b.volume, 0) / vol;
      expect(v.value[i]).toBeCloseTo(mean, 8);
      expect(v.dev[i]).toBeCloseTo(Math.sqrt(Math.max(0, square - mean * mean)), 5);
    }
  });

  it('retracement and extension: the prices anybody works out by hand', () => {
    const ctx = mockCtx();
    // From 80 up to 160: 0 is where the move ended.
    const fib = texts(def('fib').geometry(make('fib', [at(10, 80), at(40, 160)]), ctx));
    expect(fib).toEqual(expect.arrayContaining(['0 (160.00)', '0.236 (141.12)', '0.382 (129.44)', '0.5 (120.00)', '0.618 (110.56)', '0.786 (97.12)', '1 (80.00)', '1.618 (30.56)']));
    // Up by 30, back to 100: the next move starts there.
    const ext = texts(def('fibext').geometry(make('fibext', [at(10, 80), at(30, 110), at(40, 100)]), ctx));
    expect(ext).toEqual(expect.arrayContaining(['0 (100.00)', '0.618 (118.54)', '1 (130.00)', '1.618 (148.54)', '2.618 (178.54)']));
  });

  it('angles as they are seen, distances and ranges', () => {
    expect(angleDeg({ x: 0, y: 100 }, { x: 100, y: 0 })).toBeCloseTo(45);
    expect(angleDeg({ x: 0, y: 0 }, { x: Math.sqrt(3), y: 1 })).toBeCloseTo(-30);
    const bars = walk(100);
    const ctx = mockCtx({ bars });
    const d = make('datepricerange', [at(20, 140), at(31, 133)]);
    const volume = bars.slice(20, 32).reduce((s, b) => s + b.volume, 0);
    expect(rangeStats(d, ctx, 'both').slice(0, 2)).toEqual(['−7.00 (−5.00%) −700', '11 bars, 11d']);
    expect(rangeStats(d, ctx, 'both')[2]).toContain((volume / 1e6).toFixed(2));
  });

  it('pitchforks: where the middle line begins and what it runs through', () => {
    const [a, b, c] = [{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 30, y: 4 }];
    expect(forkBase('original', a, b, c)).toEqual({ from: a, through: { x: 20, y: 12 } });
    expect(forkBase('schiff', a, b, c)).toEqual({ from: { x: 0, y: 10 }, through: { x: 20, y: 12 } });
    expect(forkBase('modified', a, b, c)).toEqual({ from: { x: 5, y: 10 }, through: { x: 20, y: 12 } });
  });
});

describe('settings the help pages name', () => {
  const ctx = mockCtx();
  it('a range shows only the figures that are wanted, and goes on to the edges', () => {
    const d = (style: Drawing['style']): Drawing => make('pricerange', [at(20, 100), at(30, 110)], style);
    const label = (style: Drawing['style']): string => texts(def('pricerange').geometry(d(style), ctx)).join('|');
    expect(label({})).toBe('10.00 (10.00%) 1000');
    expect(label({ statPrice: false })).toBe('10.00% 1000');
    expect(label({ statPercent: false, statTicks: false })).toBe('10.00');
    expect(label({ statPrice: false, statPercent: false, statTicks: false })).toBe('');
    const width = (style: Drawing['style']): number[] => {
      const xs = def('pricerange').geometry(d(style), ctx).flatMap((s) => (s.k === 'poly' ? s.pts.map((p) => p.x) : []));
      return [Math.min(...xs), Math.max(...xs)];
    };
    expect(width({})).toEqual([200, 300]);
    expect(width({ extendL: true, extendR: true })).toEqual([-60, 1060]);
    expect(def('pricerange').reach?.(d({ extendR: true }))).toBeNull();
  });

  it('a range of dates and prices: each of its six figures can be left out, its border has a width and a dash', () => {
    const shapes = (style: Drawing['style']): Shape[] => def('datepricerange').geometry(make('datepricerange', [at(20, 100), at(30, 110)], style), ctx);
    const words = (style: Drawing['style']): string => texts(shapes(style)).join('|');
    const all = words({});
    const figures = { statPrice: '10.00', statPercent: '10.00%', statTicks: '1000', statBars: '10 bars', statTime: '10d', showVolume: 'Vol' };
    for (const [key, figure] of Object.entries(figures)) {
      expect(all, key).toContain(figure);
      const rest = words({ [key]: false });
      expect(rest.length, key).toBeLessThan(all.length);
      // The difference of 10.00 is also the beginning of 10.00%.
      if (key !== 'statPrice') expect(rest, key).not.toContain(figure);
      else expect(rest).not.toContain('10.00 ');
    }
    expect(words(Object.fromEntries(Object.keys(figures).map((k) => [k, false])))).toBe('');
    const strokes = (style: Drawing['style']): unknown[] => shapes(style).flatMap((x) => (x.k === 'poly' && x.stroke?.width === 3 ? [x.stroke] : []));
    expect(strokes({ borderWidth: 3 })).toEqual([]);
    expect(strokes({ border: true, borderWidth: 3, borderDash: 'dotted', borderColor: '#123456' })).toEqual([{ color: '#123456', width: 3, dash: 'dotted' }]);
  });
  it('a level carries words of its own, which no template and no other drawing takes over', () => {
    const d = make('fib', [at(10, 80), at(40, 160)]);
    const part = def('fib').editPart?.(d, 'level:0.618');
    expect(part).toMatchObject({ part: 'text:0.618', value: '', next: 'text:0.786', previous: 'text:0.5' });
    expect(def('fib').editPart?.(d, 'trend')).toBeNull();
    const with1 = { ...d, ...part?.apply(d, ' Strong resistance ') };
    expect(with1.style).toEqual({});
    expect(texts(def('fib').geometry(with1, ctx))).toContain('Strong resistance');
    expect(texts(def('fib').geometry({ ...with1, style: { texts: false } }, ctx))).not.toContain('Strong resistance');
    const input = def('fib').inputs?.(with1, ctx);
    expect(Object.values(input?.values ?? {}).filter(Boolean)).toEqual(['Strong resistance']);
    expect(def('fib').editPart?.(with1, 'text:0.618')?.apply(with1, '')).toEqual({ data: { texts: {} } });
    // What another version or a damaged file left there does no harm.
    expect(() => def('fib').geometry({ ...d, data: { texts: { l4: 5, l3: null } } }, ctx)).not.toThrow();
  });

  it('a regression can be shown without its middle line', () => {
    const c = mockCtx({ bars: walk(100) });
    const lines = (style: Drawing['style']): number => def('regression').geometry(make('regression', [at(20, 1), at(60, 1)], style), c).filter((s) => s.k === 'line').length;
    expect(lines({}) - lines({ useBase: false })).toBe(1);
  });

  it('a drawing whose pane is gone comes to the middle of another, upside up', () => {
    const c = mockCtx();
    const [a, b] = midway([at(10, 30), at(20, 70)], c).map((p) => c.y(p.p) / c.h);
    expect(a).toBeCloseTo(0.7);
    expect(b).toBeCloseTo(0.3);
    expect(c.y(midway([at(10, 30)], c)[0].p) / c.h).toBeCloseTo(0.5);
  });

  it('what counts from bars that are not loaded says so instead of a wrong figure', () => {
    const bars = walk(100);
    const asked: number[] = [];
    const older = (state: 'coming' | 'far'): GeoCtx => mockCtx({ bars, older: { back: (x) => (x < T0 ? (asked.push(x), state) : 'there') } });
    const drawn = (id: string, points: Anchor[], c: GeoCtx): string => texts(def(id).geometry(make(id, points), c)).join('|');
    expect(drawn('avwap', [at(-400, 100)], older('coming'))).toBe('Loading older bars…');
    expect(drawn('avwap', [at(-9000, 100)], older('far'))).toContain('A longer interval');
    expect(drawn('regression', [at(-40, 1), at(50, 1)], older('coming'))).toBe('Loading older bars…');
    expect(drawn('daterange', [at(-40, 100), at(50, 120)], older('coming'))).toBe('90 bars, 90d');
    expect(drawn('daterange', [at(10, 100), at(50, 120)], older('coming'))).toContain('Vol');
    expect(positionState(make('long', [at(-40, 130), at(50, 160), at(50, 120)]), older('coming'))).toEqual({ kind: 'waiting' });
    expect(asked).toContain(T0 - 400 * DAY);
    // Its note is in sight, although its anchor is far to the left.
    const note = def('avwap').geometry(make('avwap', [at(-400, 100)]), older('coming'))[0] as TextShape;
    expect(note.x).toBe(8);
  });

  it('older bars: fetched once for all who ask, and not where the interval has none', async () => {
    vi.useFakeTimers();
    const reached: number[] = [];
    const chart = { symbol: 'A', tf: '1h', data: { more: true, allSourceBars: () => [{ time: 1000 * 3600 }] }, time: { timeToLogical: (x: number) => x / 3600 - 1000 }, reach: async (x: number) => (reached.push(x), true) };
    const h = new DrawingHistory(chart as unknown as ChartController);
    expect(h.back(1000 * 3600)).toBe('there');
    expect([h.back(900 * 3600), h.back(700 * 3600), h.back(800 * 3600)]).toEqual(['coming', 'coming', 'coming']);
    await vi.runAllTimersAsync();
    expect(reached).toEqual([700 * 3600]);
    expect(h.back(-20_000 * 3600)).toBe('far');
    chart.data.more = false;
    expect(h.back(900 * 3600)).toBe('far');
    // The first bar of a longer interval may begin after the place of an anchor inside of it.
    expect(h.back(999.5 * 3600)).toBe('there');
    vi.useRealTimers();
  });
});
