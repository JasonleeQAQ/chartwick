import { describe, expect, it } from 'vitest';
import type { Pt } from './geometry';
import './messages';
import { DAY, mockCtx, T0 } from './mock-context';
import type { Anchor, Drawing } from './model';
import { tool } from './registry';
import type { LineShape, PolyShape, Shape, TextShape } from './shapes';
import './tools';

/** Where the lines of some tools really lie: 10 px per bar, price 200 at the top (0) and 0 at the bottom (500). */
const ctx = mockCtx();
const at = (bar: number, p: number): Anchor => ({ t: T0 + bar * DAY, p });
const draw = (id: string, points: Anchor[], over: Partial<Drawing> = {}, c = ctx): Shape[] => {
  const def = tool(id);
  if (!def) throw new Error(`no tool ${id}`);
  return def.geometry({ id: 'x', tool: id, pane: 'main', points, style: {}, z: 0, createdAt: 0, ...over }, c);
};
const polys = (s: Shape[]): PolyShape[] => s.filter((x) => x.k === 'poly');
const texts = (s: Shape[]): TextShape[] => s.filter((x) => x.k === 'text');
const away = (pts: readonly Pt[], p: Pt): number => Math.min(...pts.map((q) => Math.hypot(q.x - p.x, q.y - p.y)));

describe('Fibonacci channel', () => {
  const s = draw('fibchannel', [at(10, 80), at(30, 120), at(42, 95)]);
  const level = (v: number): LineShape | undefined => s.find((x): x is LineShape => x.k === 'line' && x.part === `level:${v}`);
  it('has 0 on the first two points, 1 through the third, the others between and beyond', () => {
    expect([level(0)?.a, level(0)?.b]).toEqual([{ x: 100, y: 300 }, { x: 300, y: 200 }]);
    // The line through both points is at 140 above the third, which lies at 262.5: a step of 122.5.
    for (const v of [0.382, 0.5, 0.618, 1, 1.618, 2.618]) {
      expect(level(v)?.a.y, `${v}`).toBeCloseTo(300 + 122.5 * v, 6);
      expect(level(v)?.b.y, `${v}`).toBeCloseTo(200 + 122.5 * v, 6);
    }
    expect(level(0.25), 'a level that is off').toBeUndefined();
  });
  it('counts from the other side when reversed', () => {
    const r = draw('fibchannel', [at(10, 80), at(30, 120), at(42, 95)], { style: { reverse: true } });
    expect(r.find((x): x is LineShape => x.k === 'line' && x.part === 'level:1')?.a).toEqual({ x: 100, y: 300 });
  });
});

describe('sine line', () => {
  it('has its crest on the first point, its trough on the second, and goes on to both edges', () => {
    const [wave] = polys(draw('sine', [at(20, 150), at(30, 50)]));
    // 200 px at x = 200 and 300, 125 and 375 high; a whole wave is 200 px long.
    const y = (x: number): number => wave.pts.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a)).y;
    for (const [x, want] of [[200, 125], [300, 375], [250, 250], [400, 125], [500, 375], [100, 375]]) expect(Math.abs(y(x) - want), `at ${x}`).toBeLessThan(16);
    expect(Math.min(...wave.pts.map((p) => p.y))).toBeGreaterThanOrEqual(125 - 1e-6);
    expect(Math.max(...wave.pts.map((p) => p.y))).toBeLessThanOrEqual(375 + 1e-6);
    expect(wave.pts[0].x).toBeLessThanOrEqual(0);
    expect(wave.pts[wave.pts.length - 1].x).toBeGreaterThanOrEqual(ctx.w);
  });
});

describe('curve', () => {
  it('runs from end to end through its third point', () => {
    const [bow] = polys(draw('curve', [at(10, 80), at(30, 120), at(18, 60)]));
    expect(away([bow.pts[0]], { x: 100, y: 300 })).toBeLessThan(1e-6);
    expect(away([bow.pts[bow.pts.length - 1]], { x: 300, y: 200 })).toBeLessThan(1e-6);
    expect(away(bow.pts, { x: 180, y: 350 })).toBeLessThan(8);
  });
});

describe('marks', () => {
  it.each([
    ['arrowleft', 1, 0],
    ['arrowright', -1, 0],
    ['arrowup', 0, 1],
    ['arrowdown', 0, -1],
  ])('%s has its tip on the point and its shaft behind it', (id, dx, dy) => {
    const [arrow] = polys(draw(id, [at(30, 100)]));
    const tip = { x: 300, y: 250 };
    expect(away(arrow.pts, tip)).toBe(0);
    for (const p of arrow.pts) expect((p.x - tip.x) * dx + (p.y - tip.y) * dy).toBeGreaterThanOrEqual(0);
    expect(Math.max(...arrow.pts.map((p) => (p.x - tip.x) * dx + (p.y - tip.y) * dy))).toBeCloseTo(22, 6);
  });
  it('a flag stands on its point, the cloth at the top and to the right', () => {
    const s = draw('flag', [at(30, 100)]);
    const pole = s.find((x): x is LineShape => x.k === 'line');
    expect([pole?.a, pole?.b]).toEqual([{ x: 300, y: 250 }, { x: 300, y: 224 }]);
    const [cloth] = polys(s);
    for (const p of cloth.pts) expect(p.x > 300 && p.y >= 224 && p.y < 240).toBe(true);
  });
  it('a note opens its text only while it is pointed at or selected', () => {
    const open = mockCtx({ active: true });
    expect(texts(draw('note', [at(30, 100)], { text: 'Earnings beat' }))).toHaveLength(0);
    expect(texts(draw('note', [at(30, 100)], { text: 'Earnings beat' }, open)).map((x) => x.text)).toEqual(['Earnings beat']);
    expect(texts(draw('note', [at(30, 100)], {}, open))).toHaveLength(0);
  });
});

describe('table', () => {
  const grid = { cells: [['a', 'b'], ['c', 'd']], widths: [80, 90] };
  const after = (id: string): unknown => {
    const d: Drawing = { id: 'x', tool: 'table', pane: 'main', points: [at(30, 100)], style: {}, z: 0, createdAt: 0, data: grid };
    const next = tool('table')?.menu?.(d, 'cell:0:1').find((x) => x?.id === id)?.apply?.(d, ctx)?.data as typeof grid | undefined;
    return next?.cells;
  };
  it('puts rows and columns beside the cell that was clicked, and takes out its own', () => {
    expect(after('rowAbove')).toEqual([['', ''], ['a', 'b'], ['c', 'd']]);
    expect(after('rowBelow')).toEqual([['a', 'b'], ['', ''], ['c', 'd']]);
    expect(after('colLeft')).toEqual([['a', '', 'b'], ['c', '', 'd']]);
    expect(after('colRight')).toEqual([['a', 'b', ''], ['c', 'd', '']]);
    expect(after('rowRemove')).toEqual([['c', 'd']]);
    expect(after('colRemove')).toEqual([['a'], ['c']]);
  });
});
