import { describe, expect, it } from 'vitest';
import { getPath } from '../core/paths';
import { setLang, t } from '../core/i18n';
import { offScreen } from './edit';
import { hitShapes, touchesRect } from './hittest';
import './messages';
import './more-messages';
import { DAY, mockCtx, T0 } from './mock-context';
import type { Anchor, Drawing } from './model';
import { allTools, styleDiff, styleOf, tool, toolsReady, type ToolDef } from './registry';
import { drawable, type LineShape, type Shape, type TextShape } from './shapes';
import './tools';
import { readableRows } from './tools/fib';
import type { PositionStyle } from './tools/position';
import { positionFacts, positionState } from './tools/position';
import { vwapScript } from './tools/avwap-script';
import { regression } from './tools/channels';
import { waveLabel } from './tools/elliott';
import { noise, outcome } from './tools/forecast';
import { vwap } from './tools/volume';
import { ratio } from './tools/patterns';

await toolsReady(allTools().map((d) => d.id));

const at = (bar: number, p: number): Anchor => ({ t: T0 + bar * DAY, p });
const PLACES = [at(10, 80), at(30, 120), at(42, 95), at(55, 140), at(63, 100), at(70, 130), at(80, 90)];
const ctx = mockCtx({ active: true });

export const count = (d: ToolDef): number => (typeof d.points === 'number' ? d.points : 4);
function make(d: ToolDef, over: Partial<Drawing> = {}): Drawing {
  let points = d.screen ? [{ t: 0.3, p: 0.4 }] : PLACES.slice(0, count(d));
  if (d.complete) points = d.complete(points, ctx);
  const out: Drawing = { id: 'x', tool: d.id, pane: 'main', points, style: {}, z: 0, createdAt: 0, text: d.text ? 'Hello' : undefined, ...over };
  const data = d.capture?.(out, ctx);
  return data ? { ...out, data } : out;
}
const lines = (s: Shape[]): LineShape[] => s.filter((x) => x.k === 'line');
const texts = (s: Shape[]): string[] => s.filter((x): x is TextShape => x.k === 'text').map((x) => x.text);

describe.each(allTools().map((d) => [d.id, d] as const))('%s', (_id, def) => {
  const d = make(def);
  it('draws only finite shapes and can be hit where it is drawn', () => {
    const shapes = def.geometry(d, ctx);
    expect(shapes.length).toBeGreaterThan(0);
    expect(shapes.every(drawable)).toBe(true);
    let hits = 0;
    for (let x = 0; x < ctx.w; x += 7) for (let y = 0; y < ctx.h; y += 7) if (hitShapes(shapes, { x, y }, ctx)) hits++;
    expect(hits).toBeGreaterThan(0);
  }, 30_000);
  it('is only skipped when nothing of it is in sight', () => {
    if (def.screen) return;
    const still = { ...ctx, active: false };
    for (let k = 0; k < 160; k++) {
      // Everywhere around the pane, near its edges above all
      const turn = (k * 2.399963) % (2 * Math.PI);
      const far = 0.4 + ((k * 7) % 17) / 14;
      const [dx, dp] = [Math.round(Math.cos(turn) * far * 100), Math.sin(turn) * far * 200];
      const moved = { ...d, points: d.points.map((p) => ({ t: p.t + dx * DAY, p: p.p + dp })) };
      if (!offScreen(moved, still)) continue;
      expect(touchesRect(def.geometry(moved, still).filter(drawable), { x: 0, y: 0 }, { x: ctx.w, y: ctx.h }, still), `${dx} bars, ${dp}`).toBe(false);
    }
  }, 30_000);
  it('draws a preview from its first point on', () => {
    for (let n = 1; n < count(def); n++) expect(() => def.geometry({ ...d, points: d.points.slice(0, n) }, ctx)).not.toThrow();
  });
  it('has settings that exist in its defaults, and names in both languages', () => {
    for (const p of def.props) expect(getPath(def.defaults, p.key), p.key).toBeDefined();
    for (const lang of ['en', 'zh'] as const) {
      setLang(lang);
      for (const key of [def.title, def.section, ...def.props.map((p) => p.label), ...(def.menu?.(d) ?? []).map((m) => m.label)]) {
        if (/^(dr|tool)\./.test(key)) expect(t(key), key).not.toBe(key);
      }
    }
    setLang('en');
  });
  it('keeps its form when a grip is put back where it is', () => {
    if (!def.handles || !def.moveHandle) return;
    for (const h of def.handles(d, ctx)) {
      const next = { ...d, ...def.moveHandle(d, h.id, h, ctx, false) };
      const before = def.geometry(d, ctx);
      const after = def.geometry(next, ctx);
      expect(after.length, h.id).toBe(before.length);
      next.points.forEach((p) => expect(Number.isFinite(p.t) && Number.isFinite(p.p)).toBe(true));
      const grips = def.handles(next, ctx);
      const same = grips.find((g) => g.id === h.id);
      expect(Math.abs((same?.x ?? 0) - h.x), `${h.id} x`).toBeLessThanOrEqual(ctx.spacing);
      expect(same?.y, `${h.id} y`).toBeCloseTo(h.y, 0);
    }
  });
  it('applies its menu entries', () => {
    for (const m of def.menu?.(d) ?? []) for (const a of m.submenu ?? [m]) {
      const next = { ...d, ...a.apply?.(d, ctx) };
      expect(tool(next.tool)?.geometry(next, ctx).every(drawable), a.id).toBe(true);
    }
  });
});

describe('styles', () => {
  it('stores only what differs and completes it again', () => {
    const def = tool('fib') as ToolDef;
    const full = { ...def.defaults, reverse: true };
    expect(styleDiff('fib', full)).toEqual({ reverse: true });
    expect(styleOf<{ reverse: boolean; levels: object }>(make(def, { style: { reverse: true } })).levels).toEqual(def.defaults.levels);
  });
});

describe('Fibonacci retracement', () => {
  const def = tool('fib') as ToolDef;
  it('puts 0 at the last and 1 at the first point, and swaps them when reversed', () => {
    const y = (style: object, part: string): number => (def.geometry(make(def, { style: style as never }), ctx).find((s) => s.k === 'line' && s.part === part) as LineShape).a.y;
    expect(y({}, 'level:0')).toBeCloseTo(ctx.y(120));
    expect(y({}, 'level:1')).toBeCloseTo(ctx.y(80));
    expect(y({}, 'level:0.5')).toBeCloseTo(ctx.y(100));
    expect(y({ reverse: true }, 'level:0')).toBeCloseTo(ctx.y(80));
  });
  it('spaces levels evenly on a log scale when asked', () => {
    const log = mockCtx({ log: true });
    const d = make(def, { points: [at(1, 10), at(20, 160)], style: { logLevels: true } });
    expect(texts(def.geometry(d, log))).toContain('0.5 (40.00)');
    expect(texts(def.geometry(d, ctx))).toContain('0.5 (85.00)');
  });
  it('writes levels as percent and hides prices', () => {
    expect(texts(def.geometry(make(def, { style: { showLevels: 'percents', showPrices: false } }), ctx))).toContain('61.80%');
  });
});

describe('extended lines', () => {
  it('reach both edges', () => {
    const [l] = lines((tool('extended') as ToolDef).geometry(make(tool('extended') as ToolDef), ctx));
    expect(l.extA && l.extB).toBe(true);
  });
});

describe('regression', () => {
  it('fits a straight line exactly', () => {
    const r = regression([1, 3, 5, 7]);
    expect(r?.from).toBeCloseTo(1);
    expect(r?.to).toBeCloseTo(7);
    expect(r?.deviation).toBeCloseTo(0);
    expect(r?.r).toBeCloseTo(1);
    expect(regression([1])).toBeNull();
  });
});

describe('positions', () => {
  const bar = (i: number, low: number, high: number) => ({ time: T0 + i * DAY, open: low, high, low, close: (low + high) / 2, volume: 1 });
  const d: Drawing = { id: 'l', tool: 'long', pane: 'main', points: [at(0, 100), at(5, 120), at(5, 90)], style: {}, z: 0, createdAt: 0 };
  it('sizes the position by risk and by leverage', () => {
    // 1 % of 10,000 = 100 at risk, 10 per unit → 10 units.
    expect(positionFacts(d)).toMatchObject({ quantity: 10, profit: 200, loss: 100, ratio: 2 });
    const s = { ...styleOf<PositionStyle>(d), risk: 50 };
    expect(positionFacts(d, s).quantity).toBe(100);
    expect(positionFacts(d, { ...s, leverage: 5 }).quantity).toBe(500);
  });
  it('counts what a point of a contract is worth, and rounds the quantity down', () => {
    // An account of 100,000 risking 1 % on ES: 10 points to the stop are 500 a contract.
    const s = { ...styleOf<PositionStyle>(d), account: 100_000, leverage: 20 };
    expect(positionFacts(d, s, 50)).toMatchObject({ quantity: 2, riskCash: 1000, profit: 2000, loss: 1000 });
    expect(positionFacts(d, { ...s, risk: 1.4, precision: '0' }, 50)).toMatchObject({ quantity: 2, loss: 1000 });
    expect(positionFacts(d, { ...s, risk: 1.4, precision: '1' }, 50).quantity).toBe(2.8);
    expect(positionFacts(d, { ...s, risk: 50, leverage: 1 }, 50).quantity).toBe(20);
  });
  it('follows the bars: entry, then target or stop', () => {
    const run = (...bars: Array<[number, number]>) => positionState(d, mockCtx({ bars: bars.map(([l, h], i) => bar(i, l, h)) })).kind;
    expect(run([101, 103], [102, 105])).toBe('waiting');
    expect(run([99, 103], [102, 105])).toBe('open');
    expect(run([99, 103], [102, 121])).toBe('target');
    expect(run([99, 103], [89, 121])).toBe('stop');
  });
  it('names its prices for alerts', () => {
    expect(tool('long')?.levels?.(d, ctx)).toEqual([
      { name: 'dr.pos.level.entry', price: 100 },
      { name: 'dr.pos.level.target', price: 120 },
      { name: 'dr.pos.level.stop', price: 90 },
    ]);
  });
  it('mirrors into a short position', () => {
    const r = (tool('long') as ToolDef).menu?.(d)[0].apply?.(d, ctx);
    expect(r).toMatchObject({ tool: 'short', points: [{ p: 100 }, { p: 80 }, { p: 110 }] });
  });
});

describe('Shift', () => {
  it('makes lines level and boxes square', () => {
    const line = (tool('trendline') as ToolDef).constrain?.([at(10, 100), at(40, 103)], 1, ctx, true) as Anchor[];
    expect(line[1].p).toBe(100);
    const diag = (tool('trendline') as ToolDef).constrain?.([at(10, 100), at(40, 200)], 1, ctx, true) as Anchor[];
    expect(Math.abs(ctx.x(diag[1].t) - ctx.x(diag[0].t))).toBeCloseTo(Math.abs(ctx.y(diag[1].p) - ctx.y(diag[0].p)));
    const box = (tool('rectangle') as ToolDef).constrain?.([at(10, 100), at(40, 110)], 1, ctx, true) as Anchor[];
    expect(Math.abs(ctx.x(box[1].t) - ctx.x(box[0].t))).toBeCloseTo(Math.abs(ctx.y(box[1].p) - ctx.y(box[0].p)));
  });
});

describe('waves and patterns', () => {
  it('labels waves by their degree', () => {
    expect(['1', '3', 'A'].map((w) => waveLabel(w, 'minor'))).toEqual(['1', '3', 'A']);
    expect(['1', '3', 'A'].map((w) => waveLabel(w, 'intermediate'))).toEqual(['(1)', '(3)', '(A)']);
    expect(['1', '3', 'A'].map((w) => waveLabel(w, 'primary'))).toEqual(['①', '③', 'Ⓐ']);
    expect(['1', '4', 'A'].map((w) => waveLabel(w, 'cycle'))).toEqual(['I', 'IV', 'a']);
    expect(['1', '4', 'A'].map((w) => waveLabel(w, 'minuette'))).toEqual(['(i)', '(iv)', '(a)']);
    expect(['1', 'A'].map((w) => waveLabel(w, 'minute'))).toEqual(['[i]', 'ⓐ']);
  });
  it('compares price moves', () => {
    expect(ratio(at(0, 100), at(1, 200), at(1, 200), at(2, 138.2))).toBe('0.618');
    expect(ratio(at(0, 100), at(1, 100), at(1, 200), at(2, 150))).toBe('');
  });
});

describe('forecasts and VWAP', () => {
  const bars = mockCtx().bars;
  const f = (target: number, bar: number): Drawing => make(tool('forecast') as ToolDef, { points: [at(10, bars[10].close), at(bar, target)] });
  it('tells whether the target was reached in time', () => {
    expect(outcome(f(bars[20].high, 30), ctx)).toBe('success');
    expect(outcome(f(500, 30), ctx)).toBe('failure');
    expect(outcome(f(500, 300), ctx)).toBe('open');
  });
  it('copies bars, mirrors and flips them', () => {
    const def = tool('barspattern') as ToolDef;
    const d = make(def, { points: def.complete?.([at(10, 1), at(20, 1)], ctx) ?? [] });
    const copy = (d.data?.bars ?? []) as number[][];
    expect(copy.length).toBe(11);
    expect(d.points[0].p).toBe(Math.min(...copy.map((b) => b[2])));
    const [mirror, flip] = def.menu?.(d) ?? [];
    expect(((mirror.apply?.(d, ctx)?.data?.bars ?? []) as number[][])[0]).toEqual([copy[10][3], copy[10][1], copy[10][2], copy[10][0]]);
    expect(flip.apply?.(d, ctx)?.points?.map((p) => p.p)).toEqual([d.points[1].p, d.points[0].p]);
  });
  it('makes the same ghost bars again', () => {
    expect(noise(5, 9)).toBe(noise(5, 9));
    const all = Array.from({ length: 1000 }, (_, i) => noise(3, i));
    expect(all.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(all.reduce((a, b) => a + b) / 1000).toBeCloseTo(0.5, 1);
  });
  it('weights prices by volume', () => {
    const two = [
      { time: 0, open: 1, high: 10, low: 10, close: 10, volume: 1 },
      { time: 1, open: 1, high: 20, low: 20, close: 20, volume: 3 },
    ];
    const v = vwap(two, 0, 'close');
    expect(Array.from(v.value)).toEqual([10, 17.5]);
    expect(v.dev[1]).toBeCloseTo(Math.sqrt((1 * 7.5 ** 2 + 3 * 2.5 ** 2) / 4));
    expect(Number.isNaN(vwap([{ ...two[0], volume: 0 }], 0, 'close').value[0])).toBe(true);
  });
});

describe('an anchored VWAP as a script', () => {
  const d: Drawing = { id: 'v', tool: 'avwap', pane: 'main', points: [at(3, 1)], style: {}, z: 0, createdAt: 0 };
  it('has the anchor in milliseconds, the source and the bands that are on', () => {
    const s = vwapScript(d, 'Anchored "VWAP"');
    expect(s).toContain(`input.time(${(T0 + 3 * DAY) * 1000}, "Anchor")`);
    expect(s).toContain('indicator("Anchored VWAP"');
    expect(s).toContain('input.source(hlc3, ');
    expect(s.match(/^plot\(/gm)).toHaveLength(3);
  });
  it('takes bands in percent, or none', () => {
    const { bands } = styleOf<{ bands: Record<string, { on: boolean; k: number; c: string }> } & ReturnType<typeof styleOf>>(d);
    const off = Object.fromEntries(Object.entries(bands).map(([k, b]) => [k, { ...b, on: false }]));
    expect(vwapScript({ ...d, style: { bandMode: 'percent' } }, 'V')).toContain('width = vwap / 100');
    expect(vwapScript({ ...d, style: { bands: off } }, 'V')).not.toContain('width');
  });
});

describe('labels of levels', () => {
  const rows = (step: number) => [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1].map((v) => ({ v, y: 100 + v * step }));

  it('writes all where there is room', () => {
    expect(readableRows(rows(200), 12).size).toBe(7);
  });

  it('writes no label over another; both ends come first', () => {
    expect([...readableRows(rows(30), 12)].sort()).toEqual([0, 0.382, 1]);
    expect([...readableRows(rows(12), 12)].sort()).toEqual([0, 1]);
    expect([...readableRows(rows(3), 12)]).toEqual([0]);
  });
});
