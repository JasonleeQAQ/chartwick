import { t } from '../../core/i18n';
import { withAlpha } from '../../ui/color';
import type { OptionSpec } from '../../ui/options';
import { angle45, anglePath } from '../constrain';
import { barsBetween, lacking, toPt, type GeoCtx } from '../context';
import { dist, ellipsePts, quadPts, type Pt } from '../geometry';
import type { Drawing } from '../model';
import { defineTools, strokeOf, styleOf, type Style, type ToolAction, type ToolDef } from '../registry';
import { line, poly, rect, text, type Shape } from '../shapes';
import { priceLine, spanOf, timeLine } from '../stats';
import { BLUE, fillDefaults, fillProps, GREEN, lineDefaults, lineProps, RED } from '../style';

const forecast = (id: string, points: ToolDef['points'], more: Pick<ToolDef, 'geometry' | 'defaults' | 'props'> & Partial<ToolDef>): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'forecast',
  section: 'dr.section.forecast',
  points,
  ...more,
});

// --- Position forecast -------------------------------------------------------------------

export type Outcome = 'open' | 'success' | 'failure';

/** Reached if a bar after the start traded at the target in time; failed once the time is over without that. */
export function outcome(d: Drawing, ctx: GeoCtx): Outcome {
  const [a, b] = d.points;
  const last = ctx.bars[ctx.bars.length - 1];
  if (!b || !last || b.t <= a.t || lacking(ctx, a.t)) return 'open';
  const up = b.p >= a.p;
  const from = ctx.index(a.t) + 1;
  const to = Math.min(ctx.bars.length - 1, ctx.index(b.t));
  for (let i = Math.max(0, from); i <= to; i++) if (up ? ctx.bars[i].high >= b.p : ctx.bars[i].low <= b.p) return 'success';
  return last.time > b.t ? 'failure' : 'open';
}

interface ForecastStyle extends Style {
  sourceBg: string;
  targetBg: string;
  successBg: string;
  failureBg: string;
}

function forecastShapes(d: Drawing, ctx: GeoCtx): Shape[] {
  const s = styleOf<ForecastStyle>(d);
  const [A, B] = d.points;
  const a = toPt(ctx, A);
  if (!B) return [text(a.x, a.y - 8, ctx.price(A.p), s.fontSize, '#ffffff', { h: 'center', v: 'bottom', bg: s.sourceBg, pad: 5, radius: 4 })];
  const b = toPt(ctx, B);
  const span = spanOf(A, B, ctx);
  const up = b.y <= a.y;
  // The path leaves level and bends towards the target.
  const curve = quadPts(a, { x: (a.x + b.x) / 2 + (b.x - a.x) / 4, y: a.y }, b);
  const result = outcome(d, ctx);
  const box = { h: 'center', align: 'center', pad: 6, radius: 4, part: 'stats' } as const;
  const out: Shape[] = [
    poly(curve, { stroke: strokeOf(s), capB: 'arrow' }),
    text(a.x, a.y + (up ? 10 : -10), `${ctx.price(A.p)}\n${ctx.time(A.t)}`, s.fontSize, '#ffffff', { ...box, v: up ? 'top' : 'bottom', bg: s.sourceBg }),
    text(b.x, b.y + (up ? -10 : 10), `${ctx.price(B.p)}\n${priceLine(span, ctx)}\n${timeLine(span)}`, s.fontSize, '#ffffff', { ...box, v: up ? 'bottom' : 'top', bg: s.targetBg }),
  ];
  if (result !== 'open') {
    const height = s.fontSize * 1.3 * 3 + 16;
    out.push(text(b.x, b.y + (up ? -height - 14 : height + 14), t(`dr.outcome.${result}`), s.fontSize, '#ffffff', { ...box, v: up ? 'bottom' : 'top', bold: true, bg: result === 'success' ? s.successBg : s.failureBg }));
  }
  return out;
}

const bg = (key: string, label: string): OptionSpec => ({ key, label, kind: 'color', opacity: true });

// --- Bars pattern --------------------------------------------------------------------------

/** Longest copy, so that one drawing cannot make its document huge */
const MAX_BARS = 1000;
type Ohlc = [number, number, number, number];

interface PatternStyle extends Style {
  mode: 'bars' | 'candles' | 'hl' | 'oc' | 'open' | 'high' | 'low' | 'close' | 'hl2';
  upColor: string;
  downColor: string;
}

const barsOf = (d: Drawing): Ohlc[] => (Array.isArray(d.data?.bars) ? (d.data.bars as unknown[]).filter((b): b is Ohlc => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite)) : []);
const extent = (bars: readonly Ohlc[]): [number, number] => [Math.min(...bars.map((b) => b[2])), Math.max(...bars.map((b) => b[1]))];

function barsPattern(d: Drawing, ctx: GeoCtx): Shape[] {
  const s = styleOf<PatternStyle>(d);
  const pts = d.points.map((p) => toPt(ctx, p));
  const [a, b] = pts;
  if (!b) return [line({ x: a.x, y: 0 }, { x: a.x, y: ctx.h }, { ...strokeOf(s), dash: 'dashed' })];
  const bars = barsOf(d);
  if (bars.length < 2) return [line(a, b, { ...strokeOf(s), dash: 'dashed' })];
  // The first point stands at the lowest price of the copy, the second one at the highest: turned round it hangs upside down.
  const [lo, hi] = extent(bars);
  const k = hi > lo ? (d.points[1].p - d.points[0].p) / (hi - lo) : 1;
  const y = (p: number): number => ctx.y(d.points[0].p + (p - lo) * k);
  const step = (b.x - a.x) / (bars.length - 1);
  const x = (i: number): number => a.x + step * i;
  const half = Math.max(0.5, Math.min(12, Math.abs(step) * 0.35));
  const st = { ...strokeOf(s), dash: 'solid' as const };
  const lines: Partial<Record<PatternStyle['mode'], (q: Ohlc) => number>> = { open: (q) => q[0], high: (q) => q[1], low: (q) => q[2], close: (q) => q[3], hl2: (q) => (q[1] + q[2]) / 2 };
  const value = lines[s.mode];
  if (value) return [poly(bars.map((q, i) => ({ x: x(i), y: y(value(q)) })), { stroke: st })];
  return bars.flatMap((q, i): Shape[] => {
    const at = x(i);
    if (at < -20 || at > ctx.w + 20) return [];
    const [o, h, l, c] = q.map(y);
    const color = s.mode === 'candles' ? (q[3] >= q[0] === k >= 0 ? s.upColor : s.downColor) : s.color;
    const stroke = { ...st, color };
    if (s.mode === 'candles') return [line({ x: at, y: h }, { x: at, y: l }, { ...stroke, width: 1 }), rect({ x: at - half, y: o }, { x: at + half, y: Math.abs(c - o) < 1 ? o + 1 : c }, { fill: color, closed: true })];
    const upright = s.mode === 'oc' ? line({ x: at, y: o }, { x: at, y: c }, stroke) : line({ x: at, y: h }, { x: at, y: l }, stroke);
    if (s.mode !== 'bars') return [upright];
    return [upright, line({ x: at - half, y: o }, { x: at, y: o }, stroke), line({ x: at, y: c }, { x: at + half, y: c }, stroke)];
  });
}

const mirror: ToolAction = {
  id: 'mirror',
  label: 'dr.mirror',
  // Read backwards, a bar opens where it closed.
  apply: (d) => ({ data: { ...d.data, bars: barsOf(d).map(([o, h, l, c]): Ohlc => [c, h, l, o]).reverse() } }),
};
const flip: ToolAction = {
  id: 'flip',
  label: 'dr.flip',
  apply: (d) => (d.points[1] ? { points: [{ t: d.points[0].t, p: d.points[1].p }, { t: d.points[1].t, p: d.points[0].p }] } : null),
};

// --- Ghost feed ------------------------------------------------------------------------------

interface GhostStyle extends Style {
  upColor: string;
  downColor: string;
  size: number;
  variance: number;
}

/** 0…1, always the same for the same seed and place, so that candles keep their form while later points move. */
export function noise(seed: number, i: number): number {
  let h = Math.imul(seed ^ (i * 374761393), 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function ghost(d: Drawing, ctx: GeoCtx): Shape[] {
  const s = styleOf<GhostStyle>(d);
  const pts = d.points.map((p) => toPt(ctx, p));
  const seed = Number(d.data?.seed) || 1;
  const usual = (Number(d.data?.range) || Math.abs(d.points[0].p) * 0.01) * (s.size / 100);
  const out: Shape[] = [];
  const half = Math.max(0.5, ctx.spacing * 0.35);
  let open = d.points[0].p;
  let k = 0;
  for (let i = 1; i < d.points.length; i++) {
    const [from, to] = [d.points[i - 1], d.points[i]];
    const [i0, i1] = [ctx.index(from.t), ctx.index(to.t)];
    const n = Math.abs(i1 - i0);
    const way = Math.sign(i1 - i0);
    for (let j = 1; j <= n; j++, k++) {
      const aim = from.p + ((to.p - from.p) * j) / n;
      const close = j === n ? to.p : aim + (noise(seed, k * 3) - 0.5) * 2 * usual * (s.variance / 100);
      const top = Math.max(open, close) + noise(seed, k * 3 + 1) * usual * 0.5;
      const low = Math.min(open, close) - noise(seed, k * 3 + 2) * usual * 0.5;
      const x = pts[i - 1].x + way * j * ctx.spacing;
      if (x > -20 && x < ctx.w + 20) {
        const color = close >= open ? s.upColor : s.downColor;
        const [o, c] = [ctx.y(open), ctx.y(close)];
        out.push(line({ x, y: ctx.y(top) }, { x, y: ctx.y(low) }, { color, width: 1 }), rect({ x: x - half, y: o }, { x: x + half, y: Math.abs(c - o) < 1 ? o + 1 : c }, { fill: color, closed: true }));
      }
      open = close;
    }
  }
  if (ctx.active || out.length === 0) out.push(poly(pts, { stroke: { color: s.color, width: 1, dash: 'dashed' } }));
  return out;
}

/** Usual height of a bar lately */
function usualRange(ctx: GeoCtx): number {
  const lately = ctx.bars.slice(-100);
  return lately.length ? lately.reduce((sum, b) => sum + b.high - b.low, 0) / lately.length : 0;
}

const hash = (s: string): number => Array.from(s).reduce((h, c) => (Math.imul(h, 31) + (c.codePointAt(0) ?? 0)) | 0, 7);

// --- Projection --------------------------------------------------------------------------------

function sector(d: Drawing, ctx: GeoCtx): Shape[] {
  const s = styleOf(d);
  const [a, b, c] = d.points.map((p) => toPt(ctx, p));
  if (!b) return [];
  if (!c) return [line(a, b, strokeOf(s))];
  const r = dist(a, b);
  const angle = (p: Pt): number => Math.atan2(p.y - a.y, p.x - a.x);
  let [from, to] = [angle(b), angle(c)];
  if (to - from > Math.PI) to -= 2 * Math.PI;
  if (from - to > Math.PI) from -= 2 * Math.PI;
  const arc = ellipsePts(a, r, r, 0, from, to);
  const end = arc[arc.length - 1];
  const middle = arc[Math.floor(arc.length / 2)];
  const span = spanOf(d.points[0], { t: ctx.t(end.x), p: ctx.p(end.y) }, ctx);
  return [
    poly([a, ...arc], { fill: s.fill ? s.fillColor : undefined, closed: true }),
    line(a, b, strokeOf(s)),
    line(a, end, strokeOf(s)),
    poly(arc, { stroke: strokeOf(s), capB: 'arrow' }),
    text(middle.x, middle.y, `${priceLine(span, ctx)}\n${timeLine(span)}`, s.fontSize, '#ffffff', { h: middle.x >= a.x && middle.x < ctx.w - 150 ? 'left' : 'right', v: 'middle', bg: withAlpha(s.color, 1), pad: 6, radius: 4, part: 'stats' }),
  ];
}

const sizes: OptionSpec = { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize' };
const upDown: OptionSpec[] = [
  { key: 'upColor', label: 'dr.upColor', kind: 'color', opacity: true },
  { key: 'downColor', label: 'dr.downColor', kind: 'color', opacity: true, inline: true },
];

defineTools(
  forecast('forecast', 2, {
    defaults: { ...lineDefaults(BLUE, 2), sourceBg: BLUE, targetBg: BLUE, successBg: GREEN, failureBg: RED, fontSize: 12 },
    props: [...lineProps, bg('sourceBg', 'dr.sourceLabel'), bg('targetBg', 'dr.targetLabel'), bg('successBg', 'dr.outcome.success'), bg('failureBg', 'dr.outcome.failure'), sizes],
    constrain: angle45,
    reach: () => 220,
    geometry: forecastShapes,
    axisPrices: (d) => d.points.map((p) => ({ price: p.p, color: styleOf(d).color })),
  }),
  forecast('barspattern', 2, {
    defaults: { ...lineDefaults('#2962ff', 1), mode: 'bars', upColor: withAlpha(GREEN, 0.6), downColor: withAlpha(RED, 0.6) },
    props: [
      ...lineProps.filter((p) => p.key !== 'dash'),
      { key: 'mode', label: 'dr.mode', kind: 'select', choices: ['bars', 'candles', 'hl', 'oc', 'open', 'high', 'low', 'close', 'hl2'].map((v) => ({ value: v, label: `dr.mode.${v}` })) },
      ...upDown.map((p) => ({ ...p, when: (v: Record<string, unknown>) => v.mode === 'candles' })),
    ],
    reach: () => 20,
    // The points of the finished pattern stand on its lowest and highest price.
    complete: (pts, ctx) => {
      const [a, b] = pts[0].t <= pts[1].t ? pts : [pts[1], pts[0]];
      const from = Math.max(0, ctx.index(a.t));
      const to = Math.min(ctx.index(b.t), from + MAX_BARS - 1, ctx.bars.length - 1);
      const { bars } = barsBetween(ctx, ctx.timeAt(from), ctx.timeAt(to));
      if (bars.length < 2) return pts;
      return [
        { t: ctx.timeAt(from), p: Math.min(...bars.map((q) => q.low)) },
        { t: ctx.timeAt(to), p: Math.max(...bars.map((q) => q.high)) },
      ];
    },
    capture: (d, ctx) => ({ bars: barsBetween(ctx, d.points[0].t, d.points[1].t).bars.map((q): Ohlc => [q.open, q.high, q.low, q.close]) }),
    geometry: barsPattern,
    menu: () => [mirror, flip],
  }),
  forecast('ghostfeed', 'path', {
    defaults: { color: '#787b86', upColor: withAlpha(GREEN, 0.5), downColor: withAlpha(RED, 0.5), size: 100, variance: 50 },
    props: [...upDown, { key: 'size', label: 'dr.avgRange', kind: 'range', min: 10, max: 400 }, { key: 'variance', label: 'dr.variance', kind: 'range', min: 0, max: 100 }],
    constrain: anglePath,
    capture: (d, ctx) => ({ seed: hash(d.id), range: usualRange(ctx) }),
    geometry: ghost,
    divide: (d, f) => (Number(d.data?.range) > 0 ? { data: { ...d.data, range: Number(d.data?.range) / f } } : {}),
    menu: () => [{ id: 'shuffle', label: 'dr.shuffle', apply: (d) => ({ data: { ...d.data, seed: hash(`${String(d.data?.seed)}+`) } }) }],
  }),
  forecast('projection', 3, {
    defaults: { ...lineDefaults(BLUE, 1), ...fillDefaults(withAlpha(BLUE, 0.2)), fontSize: 12 },
    props: [...lineProps, ...fillProps, sizes],
    constrain: angle45,
    geometry: sector,
  }),
);

