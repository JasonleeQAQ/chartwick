import type { OptionSpec, Values } from '../../ui/options';
import { angle45 } from '../constrain';
import { toPt, type GeoCtx } from '../context';
import { add, dist, ellipsePts, lerp, mid, mul, sub, type Pt } from '../geometry';
import { activeLevels, fillLevelProps, levelColor, levelProps, makeLevels, tint, type Level, type Levels } from '../levels';
import type { Drawing } from '../model';
import { defineTools, strokeOf, styleOf, type ToolDef } from '../registry';
import { line, poly, text, type Shape, type Stroke } from '../shapes';
import { extendProps } from '../style';
import { band } from './channels';
import { fibDefaults, fibLabel, labelProps, levelLineProps, oneColorProps, reverseAction, trendLineProps, type FibStyle } from './fib';

export const level01 = (): Levels => makeLevels([[0, true], [0.25, true, '#ff9800'], [0.382, true, '#00bcd4'], [0.5, true, '#4caf50'], [0.618, true, '#089981'], [0.75, true, '#2962ff'], [1, true, '#787b86']]);

export const strokeAt = (l: Level, s: FibStyle): Stroke => ({ color: levelColor(l, { oneColor: s.oneColor, color: s.allColor }), width: s.levelWidth, dash: s.levelDash });
/** Fills lie under all lines. */
export const under = (fills: Shape[], lines: Shape[]): Shape[] => [...fills, ...lines];

export const fibTool = (id: string, points: number, levels: Levels, geometry: ToolDef['geometry'], o: { over?: Values; props?: OptionSpec[]; bare?: boolean; more?: Partial<ToolDef> } = {}): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'fib',
  section: 'dr.section.fib',
  points,
  defaults: fibDefaults(levels, o.over),
  props: [...(o.bare ? [] : trendLineProps), ...levelLineProps, ...levelProps(levels), ...oneColorProps, ...fillLevelProps, ...(o.props ?? []), ...labelProps.filter((p) => p.key === 'showLevels' || p.key === 'fontSize')],
  constrain: angle45,
  geometry,
  ...o.more,
});

/** Labels side by side: one that would touch the one before it is left out. */
export function roomFor(ctx: GeoCtx, size: number): (x: number, label: string) => boolean {
  const taken: Array<[number, number]> = [];
  return (x, label) => {
    const half = ctx.measure(label, `${size}px sans-serif`) / 2 + 2;
    if (taken.some(([a, b]) => x + half > a && x - half < b)) return false;
    taken.push([x - half, x + half]);
    return true;
  };
}

const trend = (pts: Pt[], s: FibStyle): Shape[] => (s.trend ? pts.slice(1).map((p, i) => line(pts[i], p, strokeOf(s), { part: 'trend' })) : []);
const tag = (v: number, s: FibStyle, ctx: GeoCtx): string => fibLabel(v, null, { ...s, showPrices: false }, ctx);

/** Upright lines at times, with bands between them and labels at the bottom. */
function columns(at: (v: number) => number, s: FibStyle, ctx: GeoCtx): Shape[] {
  const fills: Shape[] = [];
  const lines: Shape[] = [];
  let prev: number | null = null;
  for (const l of activeLevels(s.levels)) {
    const x = at(l.v);
    const st = strokeAt(l, s);
    if (s.fill && prev !== null) fills.push(poly([{ x: prev, y: -4 }, { x, y: -4 }, { x, y: ctx.h + 4 }, { x: prev, y: ctx.h + 4 }], { fill: tint(st.color, s.opacity), closed: true }));
    prev = x;
    lines.push(line({ x, y: 0 }, { x, y: ctx.h }, st, { extA: true, extB: true, part: `level:${l.v}` }));
    const label = tag(l.v, s, ctx);
    if (label) lines.push(text(x + 4, ctx.h - 6, label, s.fontSize, st.color, { h: 'left', v: 'bottom', part: `level:${l.v}` }));
  }
  return under(fills, lines);
}

const ZONES = makeLevels([0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89].map((v) => [v, true] as const));
const TIMES = makeLevels([0, 0.382, 0.5, 0.618, 1, 1.382, 1.618, 2, 2.382, 2.618, 3].map((v) => [v, true] as const));
const RINGS = makeLevels([0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236].map((v) => [v, v <= 2.618] as const));
const CHANNEL = makeLevels([[0, true], [0.25, false], [0.382, true, '#ff9800'], [0.5, true, '#4caf50'], [0.618, true, '#089981'], [0.75, false], [1, true, '#787b86'], [1.618, true, '#2962ff'], [2.618, true, '#f23645'], [3.618, true, '#9c27b0'], [4.236, false, '#e91e63']]);

/** Rings or arcs around a centre, the bands between them filled. */
function rings(curve: (v: number) => Pt[], label: (v: number) => Pt, closed: boolean, s: FibStyle, ctx: GeoCtx): Shape[] {
  const fills: Shape[] = [];
  const lines: Shape[] = [];
  let prev: Pt[] | null = null;
  for (const l of activeLevels(s.levels)) {
    if (l.v <= 0) continue;
    const pts = curve(l.v);
    const st = strokeAt(l, s);
    // The band is the outline of this ring and the way back along the inner one.
    if (s.fill) fills.push(poly(prev ? [...pts, ...prev.slice().reverse()] : closed ? pts : [...pts, label(0)], { fill: tint(st.color, s.opacity), closed: true }));
    prev = pts;
    lines.push(poly(pts, { stroke: st, closed, part: `level:${l.v}` }));
    const name = tag(l.v, s, ctx);
    const at = label(l.v);
    if (name) lines.push(text(at.x, at.y + 2, name, s.fontSize, st.color, { h: 'center', v: 'top', part: `level:${l.v}` }));
  }
  return under(fills, lines);
}

const full: OptionSpec = { key: 'full', label: 'dr.fullCircle', kind: 'bool' };
const ccw: OptionSpec = { key: 'ccw', label: 'dr.ccw', kind: 'bool' };
const PHI = (1 + Math.sqrt(5)) / 2;

const pointsOf = (d: Drawing, ctx: GeoCtx): Pt[] => d.points.map((p) => toPt(ctx, p));
const style = (d: Drawing): FibStyle => styleOf<FibStyle>(d);
const angleOf = (c: Pt, p: Pt): number => Math.atan2(p.y - c.y, p.x - c.x);

defineTools(
  fibTool(
    'fibchannel',
    3,
    CHANNEL,
    (d, ctx) => {
      const s = style(d);
      const [a, b, c] = pointsOf(d, ctx);
      if (!b) return [];
      if (!c) return [line(a, b, strokeOf(s))];
      // The third point says how far away level 1 is, measured straight up or down.
      const base = b.x === a.x ? a.y : a.y + ((b.y - a.y) * (c.x - a.x)) / (b.x - a.x);
      const dy = c.y - base;
      const fills: Shape[] = [];
      const lines: Shape[] = [];
      let prev: [Pt, Pt] | null = null;
      for (const l of activeLevels(s.levels)) {
        const v = s.reverse ? 1 - l.v : l.v;
        const [p, q]: [Pt, Pt] = [{ x: a.x, y: a.y + dy * v }, { x: b.x, y: b.y + dy * v }];
        const st = strokeAt(l, s);
        if (s.fill && prev) fills.push(band(prev[0], prev[1], p, q, tint(st.color, s.opacity), s.extendL, s.extendR, ctx));
        prev = [p, q];
        lines.push(line(p, q, st, { extA: s.extendL, extB: s.extendR, part: `level:${l.v}` }));
        const label = fibLabel(l.v, ctx.p(p.y), s, ctx);
        const left = p.x <= q.x ? p : q;
        if (label) lines.push(text(left.x - 4, left.y, label, s.fontSize, st.color, { h: 'right', v: 'middle', part: `level:${l.v}` }));
      }
      return under(fills, lines);
    },
    { bare: true, props: [...extendProps, { key: 'reverse', label: 'dr.reverse', kind: 'bool' }, ...labelProps.filter((p) => p.key === 'showPrices')], over: { opacity: 12 }, more: { menu: () => [reverseAction] } },
  ),
  fibTool('fibtimezone', 2, ZONES, (d, ctx) => {
    const s = style(d);
    const [a, b] = pointsOf(d, ctx);
    if (!b) return [];
    return [...columns((v) => a.x + (b.x - a.x) * v, s, ctx), ...trend([a, b], s)];
  }, { over: { fill: false } }),
  fibTool('fibtime', 3, TIMES, (d, ctx) => {
    const s = style(d);
    const [a, b, c] = pointsOf(d, ctx);
    if (!b) return [];
    return [...(c ? columns((v) => c.x + (b.x - a.x) * v, s, ctx) : []), ...trend(c ? [a, b, c] : [a, b], s)];
  }),
  fibTool(
    'fibfan',
    2,
    level01(),
    (d, ctx) => {
      const s = styleOf<FibStyle & { timeLevels: Levels; grid: boolean }>(d);
      const [a, b] = pointsOf(d, ctx);
      if (!b) return [];
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const fills: Shape[] = [];
      const lines: Shape[] = [];
      const fits = roomFor(ctx, s.fontSize);
      const fan = (levels: Levels, through: (v: number) => Pt, side: 'x' | 'y'): void => {
        let prev: Pt | null = null;
        for (const l of activeLevels(levels)) {
          const p = through(s.reverse ? 1 - l.v : l.v);
          const st = strokeAt(l, s);
          const far = add(a, mul(sub(p, a), 40));
          if (s.fill && prev) fills.push(poly([a, prev, far], { fill: tint(st.color, s.opacity), closed: true }));
          prev = far;
          lines.push(line(a, p, st, { extB: true, part: `level:${l.v}` }));
          if (s.grid) lines.push(side === 'y' ? line({ x: a.x, y: p.y }, { x: b.x, y: p.y }, { ...st, dash: 'dotted' }) : line({ x: p.x, y: a.y }, { x: p.x, y: b.y }, { ...st, dash: 'dotted' }));
          const label = tag(l.v, s, ctx);
          if (label && (side === 'y' || fits(p.x, label))) lines.push(side === 'y' ? text(b.x + (dx >= 0 ? 4 : -4), p.y, label, s.fontSize, st.color, { h: dx >= 0 ? 'left' : 'right', v: 'middle' }) : text(p.x, b.y + (dy >= 0 ? 4 : -4), label, s.fontSize, st.color, { h: 'center', v: dy >= 0 ? 'top' : 'bottom' }));
        }
      };
      fan(s.levels, (v) => ({ x: b.x, y: a.y + dy * v }), 'y');
      fan(s.timeLevels, (v) => ({ x: a.x + dx * v, y: b.y }), 'x');
      return under(fills, lines);
    },
    {
      bare: true,
      over: { timeLevels: level01(), grid: true, opacity: 8 },
      props: [...levelProps(level01(), { key: 'timeLevels', group: 'dr.timeLevels' }), { key: 'grid', label: 'dr.grid', kind: 'bool', group: '' }, { key: 'reverse', label: 'dr.reverse', kind: 'bool' }],
      more: { menu: () => [reverseAction] },
    },
  ),
  fibTool('fibcircles', 2, RINGS, (d, ctx) => {
    const s = style(d);
    const [a, b] = pointsOf(d, ctx);
    if (!b) return [];
    // Level 1 goes through both points.
    const c = mid(a, b);
    const [rx, ry] = [(Math.abs(b.x - a.x) / 2) * Math.SQRT2, (Math.abs(b.y - a.y) / 2) * Math.SQRT2];
    return [...rings((v) => ellipsePts(c, rx * v, ry * v), (v) => ({ x: c.x, y: c.y + ry * v }), true, s, ctx), ...trend([a, b], s)];
  }, { over: { opacity: 8 } }),
  fibTool(
    'fibarcs',
    2,
    RINGS,
    (d, ctx) => {
      const s = styleOf<FibStyle & { full: boolean }>(d);
      const [a, b] = pointsOf(d, ctx);
      if (!b) return [];
      const r = dist(a, b);
      // Half circles open towards the start of the move.
      const down = a.y >= b.y;
      const [from, to] = s.full ? [0, 2 * Math.PI] : down ? [0, Math.PI] : [Math.PI, 2 * Math.PI];
      return [...rings((v) => ellipsePts(b, r * v, r * v, 0, from, to), (v) => ({ x: b.x, y: b.y + (down || s.full ? r * v : -r * v) }), s.full, s, ctx), ...trend([a, b], s)];
    },
    { over: { full: false, opacity: 8 }, props: [full] },
  ),
  fibTool('fibwedge', 3, RINGS, (d, ctx) => {
    const s = style(d);
    const [a, b, c] = pointsOf(d, ctx);
    if (!b) return [];
    if (!c) return trend([a, b], { ...s, trend: true });
    const r = dist(a, b);
    let [from, to] = [angleOf(a, b), angleOf(a, c)];
    if (to - from > Math.PI) to -= 2 * Math.PI;
    if (from - to > Math.PI) from -= 2 * Math.PI;
    const middle = (from + to) / 2;
    const most = Math.max(1, ...activeLevels(s.levels).map((l) => l.v));
    const edge = (rad: number): Pt => ({ x: a.x + Math.cos(rad) * r * most, y: a.y + Math.sin(rad) * r * most });
    const sides = [line(a, edge(from), strokeOf(s), { part: 'trend' }), line(a, edge(to), strokeOf(s), { part: 'trend' })];
    return [...rings((v) => ellipsePts(a, r * v, r * v, 0, from, to), (v) => ({ x: a.x + Math.cos(middle) * r * v, y: a.y + Math.sin(middle) * r * v }), false, s, ctx), ...(s.trend ? sides : [])];
  }),
  fibTool(
    'fibspiral',
    2,
    makeLevels([]),
    (d, ctx) => {
      const s = styleOf<FibStyle & { ccw: boolean }>(d);
      const [a, b] = pointsOf(d, ctx);
      if (!b) return [];
      const r = dist(a, b);
      if (r < 1) return [];
      const start = angleOf(a, b);
      const turn = s.ccw ? -1 : 1;
      // A quarter turn makes the radius golden-ratio times larger; it goes on until it has left the pane.
      const most = Math.log(Math.max(4, (4 * (ctx.w + ctx.h)) / r)) / Math.log(PHI);
      const pts: Pt[] = [];
      for (let q = -12; q <= Math.min(24, most); q += 1 / 24) {
        const rad = start + (turn * q * Math.PI) / 2;
        pts.push({ x: a.x + Math.cos(rad) * r * PHI ** q, y: a.y + Math.sin(rad) * r * PHI ** q });
      }
      return [line(a, b, { ...strokeOf(s), dash: 'dashed' }, { extB: true, part: 'trend' }), poly(pts, { stroke: { ...strokeOf(s), dash: s.dash } })];
    },
    { more: { defaults: { color: '#2962ff', width: 1, dash: 'solid', ccw: false }, props: [{ key: 'color', label: 'dr.line', kind: 'color', opacity: true }, { key: 'width', label: 'dr.width', kind: 'lineWidth', inline: true }, { key: 'dash', label: 'dr.dash', kind: 'lineStyle', inline: true }, ccw] } },
  ),
  fibTool(
    'pitchfan',
    3,
    makeLevels([[0.25, true, '#ff9800'], [0.382, true, '#4caf50'], [0.5, true, '#089981'], [0.618, true, '#00bcd4'], [0.75, true, '#2962ff'], [1, true, '#9c27b0'], [1.5, false, '#f23645'], [1.75, false, '#ff9800'], [2, false, '#787b86']]),
    (d, ctx) => {
      const s = style(d);
      const [a, b, c] = pointsOf(d, ctx);
      if (!b) return [];
      if (!c) return trend([a, b], { ...s, trend: true });
      const m = mid(b, c);
      const fills: Shape[] = [];
      const lines: Shape[] = [];
      for (const end of [b, c]) {
        let prev = add(a, mul(sub(m, a), 40));
        for (const l of activeLevels(s.levels)) {
          const p = lerp(m, end, l.v);
          const st = strokeAt(l, s);
          const far = add(a, mul(sub(p, a), 40));
          if (s.fill) fills.push(poly([a, prev, far], { fill: tint(st.color, s.opacity), closed: true }));
          prev = far;
          lines.push(line(a, p, st, { extB: true, part: `level:${l.v}` }));
        }
      }
      lines.push(line(a, m, { color: '#f23645', width: s.levelWidth, dash: s.levelDash }, { extB: true, part: 'level:0' }));
      return under(fills, [...lines, ...(s.trend ? [line(b, c, strokeOf(s), { part: 'trend' })] : [])]);
    },
    { over: { opacity: 12 }, more: { section: 'dr.section.fib' } },
  ),
);

