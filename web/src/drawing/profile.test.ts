import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartController } from '../chart/controller';
import { computeProfile, type ProfileBar } from '../chart/profile/engine';
import { Emitter } from '../core/events';
import type { Bar } from '../net/types';
import { idleMs, speedTest } from '../testing/speed';
import type { VolumeSource } from './context';
import './messages';
import './more-messages';
import { DAY, mockBars, mockCtx, T0 } from './mock-context';
import type { Drawing } from './model';
import { tool, type ToolDef } from './registry';
import type { AreaShape, LineShape, Shape, TextShape } from './shapes';
import './tools';
import { VolumeBars } from './volume-bars';

const make = (id: 'vpfixed' | 'vpanchored', bars: number[], vp: object = {}): Drawing => ({
  id: `${id}${bars.join()}${JSON.stringify(vp)}`,
  tool: id,
  pane: 'main',
  points: bars.map((b) => ({ t: T0 + b * DAY, p: 100 })),
  style: { vp },
  z: 0,
  createdAt: 0,
});
const def = (d: Drawing): ToolDef => tool(d.tool) as ToolDef;
const part = (s: Shape[], name: string): LineShape | undefined => s.find((x): x is LineShape => x.k === 'line' && x.part === name);
const area = (s: Shape[]): AreaShape | undefined => s.find((x): x is AreaShape => x.k === 'area');

/** Same random bars every run, 2 % wide */
function randomBars(n: number, seed = 11): Bar[] {
  let s = seed;
  const rnd = (): number => (s = (s * 16807) % 2147483647) / 2147483647;
  let price = 100;
  return Array.from({ length: n }, (_, i) => {
    const open = price;
    const close = Math.max(20, open + (rnd() - 0.5) * 2);
    price = close;
    return { time: T0 + i * DAY, open, high: Math.max(open, close) + rnd(), low: Math.min(open, close) - rnd(), close, volume: Math.round(rnd() * 1e6) };
  });
}

/**
 * Volume below a price, straight from what the profile means: each bar's volume lies evenly between
 * its low and high. A row is the difference of two such sums. Nothing of the engine is used.
 */
const below = (bars: readonly ProfileBar[], p: number): number =>
  bars.reduce((sum, b) => sum + b.volume * (b.high > b.low ? Math.max(0, Math.min(1, (p - b.low) / (b.high - b.low))) : p > b.low ? 1 : 0), 0);

describe('volume profile drawings', () => {
  it('count what a second calculation counts', () => {
    const bars = randomBars(5000);
    let worst = 0;
    for (const [from, to, rows] of [[0, 4999, 24], [100, 160, 24], [3000, 4100, 200], [7, 7, 5], [4000, 4999, 1000]]) {
      const mine = bars.slice(from, to + 1);
      const p = computeProfile(mine, { rows });
      if (!p) throw new Error('no profile');
      const total = mine.reduce((s, b) => s + b.volume, 0);
      const low = Math.min(...mine.map((b) => b.low));
      const step = (Math.max(...mine.map((b) => b.high)) - low) / rows;
      const other = Array.from({ length: rows }, (_, i) => below(mine, low + (i + 1) * step) - below(mine, low + i * step));
      p.rows.forEach((r, i) => (worst = Math.max(worst, Math.abs(r.up + r.down - other[i]) / total)));
      expect(p.poc).toBeCloseTo(low + (other.indexOf(Math.max(...other)) + 0.5) * step, 6);
      // The value area holds its share, and without the row it took last, one of its ends, it would not.
      const inside = other.slice(p.valRow, p.vahRow + 1).reduce((a, b) => a + b, 0);
      expect(inside).toBeGreaterThanOrEqual(total * 0.7 * (1 - 1e-9));
      if (p.vahRow > p.valRow) expect(inside - Math.max(other[p.valRow], other[p.vahRow])).toBeLessThan(total * 0.7);
    }
    // Share of the whole volume a row differs by, at most
    expect(worst).toBeLessThan(1e-12);
  });

  it('take the bars between the ends, whichever is first', () => {
    const ctx = mockCtx();
    const [a, b] = [make('vpfixed', [20, 40]), make('vpfixed', [40, 20])];
    const p = computeProfile(ctx.bars.slice(20, 41), { rows: 24 });
    for (const d of [a, b]) {
      const s = def(d).geometry(d, ctx);
      expect(part(s, 'poc')?.a.y).toBeCloseTo(ctx.y(p?.poc ?? 0), 6);
      expect(part(s, 'vah')?.a.y).toBeCloseTo(ctx.y(p?.vah ?? 0), 6);
      expect([area(s)?.a.x, area(s)?.b.x]).toEqual([195, 405]);
    }
    const all = make('vpanchored', [20]);
    const q = computeProfile(ctx.bars.slice(20), { rows: 24 });
    expect(part(def(all).geometry(all, ctx), 'poc')?.a.y).toBeCloseTo(ctx.y(q?.poc ?? 0), 6);
    expect(def(all).levels?.(all, ctx).map((l) => l.price)).toEqual([q?.poc, q?.vah, q?.val]);
  });

  it('are hit on their rows and not beside them', () => {
    const ctx = mockCtx();
    const d = make('vpfixed', [20, 40]);
    const box = area(def(d).geometry(d, ctx)) as AreaShape;
    const y = ctx.y(computeProfile(ctx.bars.slice(20, 41), { rows: 24 })?.poc ?? 0);
    // 30 % of 210 pixels is the longest row.
    expect([200, 255, 270].map((x) => box.inside({ x, y }))).toEqual([true, true, false]);
    const right = make('vpfixed', [20, 40], { side: 'right' });
    const other = area(def(right).geometry(right, ctx)) as AreaShape;
    expect([330, 345, 400].map((x) => other.inside({ x, y }))).toEqual([false, true, true]);
  });

  it('let their lines go on to the edge, or until a bar trades there', () => {
    const bars = mockBars(60);
    const ctx = mockCtx({ bars });
    const poc = (extendPoc: string): number => {
      const d = make('vpfixed', [5, 20], { extendPoc });
      return part(def(d).geometry(d, ctx), 'poc')?.b.x ?? 0;
    };
    const p = computeProfile(bars.slice(5, 21), { rows: 24 })?.poc ?? 0;
    const touched = bars.findIndex((b, i) => i > 20 && b.low <= p && b.high >= p);
    expect(poc('none')).toBe(205);
    expect(poc('right')).toBe(1000);
    expect(poc('touch')).toBe(touched < 0 ? 1000 : touched * 10);
  });

  it('say when there is no volume, and draw no box', () => {
    const ctx = mockCtx({ bars: mockBars().map((b) => ({ ...b, volume: 0 })) });
    for (const d of [make('vpfixed', [20, 40]), make('vpanchored', [20])]) {
      const s = def(d).geometry(d, ctx);
      expect(s.map((x) => x.k)).toEqual(['text']);
      expect((s[0] as TextShape).text).toBe('No volume data');
      expect(def(d).levels?.(d, ctx)).toEqual([]);
      const volume: VolumeSource = { version: 0, get: () => [], problem: () => 'X: none' };
      expect((def(d).geometry(d, { ...ctx, volume })[0] as TextShape).text).toBe('X: none');
    }
    const late = make('vpanchored', [150]);
    expect((def(late).geometry(late, ctx)[0] as TextShape).text).toBe('No bars after this point yet');
  });

  it('count nothing while they are out of sight, and once while they stay the same', () => {
    let asked = 0;
    const bars = mockBars(300);
    const volume: VolumeSource = { version: 0, get: () => (asked++, bars), problem: () => '' };
    // Bar 0 far to the left: bars 200 to 299 are on screen.
    const ctx = mockCtx({ bars, volume });
    const moved = { ...ctx, x: (t: number) => ctx.x(t) - 2000, xf: (t: number) => ctx.xf(t) - 2000 };
    const d = make('vpfixed', [20, 40]);
    expect(def(d).geometry(d, moved)).toEqual([]);
    const later = make('vpanchored', [250]);
    expect(def(later).geometry(later, ctx)).toEqual([]);
    expect(asked).toBe(0);
    for (let i = 0; i < 5; i++) expect(def(d).geometry(d, { ...ctx, x: (t) => ctx.x(t) - i }).length).toBeGreaterThan(0);
    expect(asked).toBe(1);
    def(d).geometry(d, { ...ctx, version: 1 });
    expect(asked).toBe(2);
  });

  it('follow a dragged end through 5,000 bars within a frame', speedTest, async () => {
    const bars = randomBars(5000);
    const ctx = mockCtx({ bars, spacing: 0.2, volume: { version: 0, get: (_, from, to) => bars.filter((b) => b.time >= from && b.time < to), problem: () => '' } });
    let end = 4000;
    const step = (): void => {
      const d = { ...make('vpfixed', [0, end++]), id: 'dragged' };
      def(d).geometry(d, ctx);
    };
    step();
    expect(await idleMs(20, step)).toBeLessThan(8);
  });
});

describe('bars for the volume of a drawing', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
  afterEach(() => void vi.useRealTimers());

  it('are only fetched when the drawing stands still', () => {
    vi.stubGlobal('window', globalThis);
    const src = Array.from({ length: 48 }, (_, i) => ({ time: T0 + i * 3600, open: 1, high: 2, low: 1, close: 2, volume: 5 }));
    const c = {
      symbol: 'X', tf: '1h', session: undefined, info: { kind: 'crypto' }, events: new Emitter<Record<string, unknown>>(),
      data: { allSourceBars: () => src, cutoffTime: null },
    } as unknown as ChartController;
    const fetched: string[] = [];
    vi.stubGlobal('fetch', (url: string) => (fetched.push(String(url)), new Promise(() => undefined)));
    let told = 0;
    const v = new VolumeBars(c, () => told++);
    const at = (h: number): Pick<Drawing, 'id' | 'points'> => ({ id: 'a', points: [{ t: T0, p: 1 }, { t: T0 + h * 3600, p: 1 }] });
    expect(v.get(at(4), T0, T0 + 5 * 3600)).toHaveLength(5);
    const first = fetched.length;
    expect(first).toBeGreaterThan(0);
    for (let h = 5; h < 40; h++) {
      vi.advanceTimersByTime(20);
      expect(v.get(at(h), T0 - h * DAY, T0 + (h + 1) * 3600)).toHaveLength(h + 1);
    }
    expect([fetched.length, told]).toEqual([first, 0]);
    vi.advanceTimersByTime(260);
    expect(told).toBe(1);
    v.get(at(39), T0 - 39 * DAY, T0 + 40 * 3600);
    expect(fetched.length).toBeGreaterThan(first);
    v.destroy();
    vi.unstubAllGlobals();
  });
});
