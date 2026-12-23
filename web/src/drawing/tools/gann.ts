import type { OptionSpec } from '../../ui/options';
import { angle45, square } from '../constrain';
import { toAnchor, toPt, type GeoCtx } from '../context';
import { add, ellipsePts, mul, sub, type Pt } from '../geometry';
import { activeLevels, fillLevelDefaults, fillLevelProps, levelProps, levelText, makeLevels, tint, type Levels } from '../levels';
import type { Drawing } from '../model';
import { defineTools, styleOf, type ToolDef } from '../registry';
import { line, poly, rect, text, type Shape } from '../shapes';
import { fibDefaults, levelLineProps, oneColorProps, reverseAction, type FibStyle } from './fib';
import { level01, roomFor, strokeAt, under } from './fib-more';
import { boxHandles, moveBoxHandle } from './shapes';

interface BoxStyle extends FibStyle {
  timeLevels: Levels;
  angles: boolean;
  labels: boolean;
  fans: boolean;
  arcs: boolean;
}

const flag = (key: string, label: string): OptionSpec => ({ key, label, kind: 'bool', group: '' });
const corners = (d: Drawing, ctx: GeoCtx, reverse: boolean): [Pt, Pt] | null => {
  if (!d.points[1]) return null;
  const [a, b] = d.points.map((p) => toPt(ctx, p));
  // Turned round, the levels are counted from the other corner.
  return reverse ? [b, a] : [a, b];
};

const base = (id: string, more: Pick<ToolDef, 'defaults' | 'props' | 'geometry'> & Partial<ToolDef>): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'fib',
  section: 'dr.section.gann',
  points: 2,
  constrain: square,
  handles: boxHandles,
  moveHandle: moveBoxHandle,
  reach: () => 40,
  menu: (d) => [{ ...reverseAction, checked: styleOf<BoxStyle>(d).reverse }],
  ...more,
});

function gannBox(d: Drawing, ctx: GeoCtx): Shape[] {
  const s = styleOf<BoxStyle>(d);
  const ab = corners(d, ctx, s.reverse);
  if (!ab) return [];
  const [a, b] = ab;
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const fills: Shape[] = [];
  const lines: Shape[] = [];
  let prev: number | null = null;
  for (const l of activeLevels(s.levels)) {
    const y = a.y + dy * l.v;
    const st = strokeAt(l, s);
    if (s.fill && prev !== null) fills.push(rect({ x: a.x, y: prev }, { x: b.x, y }, { fill: tint(st.color, s.opacity) }));
    prev = y;
    lines.push(line({ x: a.x, y }, { x: b.x, y }, st, { part: `level:${l.v}` }));
    if (s.angles && l.v > 0) lines.push(line(a, { x: b.x, y }, { ...st, dash: 'dotted' }));
    if (!s.labels) continue;
    const [left, right] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
    lines.push(text(left - 4, y, levelText(l.v), s.fontSize, st.color, { h: 'right', v: 'middle' }), text(right + 4, y, levelText(l.v), s.fontSize, st.color, { h: 'left', v: 'middle' }));
  }
  prev = null;
  const fits = roomFor(ctx, s.fontSize);
  for (const l of activeLevels(s.timeLevels)) {
    const x = a.x + dx * l.v;
    const st = strokeAt(l, s);
    if (s.fill && prev !== null) fills.push(rect({ x: prev, y: a.y }, { x, y: b.y }, { fill: tint(st.color, s.opacity) }));
    prev = x;
    lines.push(line({ x, y: a.y }, { x, y: b.y }, st, { part: `time:${l.v}` }));
    if (s.angles && l.v > 0 && l.v < 1) lines.push(line(a, { x, y: b.y }, { ...st, dash: 'dotted' }));
    if (!s.labels || !fits(x, levelText(l.v))) continue;
    const [top, bottom] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    lines.push(text(x, top - 4, levelText(l.v), s.fontSize, st.color, { h: 'center', v: 'bottom' }), text(x, bottom + 4, levelText(l.v), s.fontSize, st.color, { h: 'center', v: 'top' }));
  }
  return under(fills, lines);
}

/** The far corner of a box that is a square on the screen: the time gives its size, the price only the direction. */
export const squareCorner = (a: Pt, b: Pt): Pt => ({ x: b.x, y: a.y + Math.abs(b.x - a.x) * (b.y > a.y ? 1 : -1) });

const CELLS = 5;
const cells = (): Levels => makeLevels(Array.from({ length: CELLS + 1 }, (_, i) => [i, true] as const));
/** Ends of the fan lines, in cells: price first, then time */
const FANS: ReadonlyArray<readonly [number, number]> = [[5, 1], [5, 2], [5, 3], [5, 4], [5, 5], [4, 5], [3, 5], [2, 5], [1, 5]];

function gannSquare(d: Drawing, ctx: GeoCtx, fixed = false): Shape[] {
  const s = styleOf<BoxStyle>(d);
  const ab = corners(d, ctx, false);
  if (!ab) return [];
  const far = fixed ? squareCorner(...ab) : ab[1];
  const [a, b] = s.reverse ? [far, ab[0]] : [ab[0], far];
  const [cx, cy] = [(b.x - a.x) / CELLS, (b.y - a.y) / CELLS];
  const fills: Shape[] = [];
  const lines: Shape[] = [];
  const levels = activeLevels(s.levels);
  for (const l of levels) {
    const st = strokeAt(l, s);
    lines.push(line({ x: a.x, y: a.y + cy * l.v }, { x: b.x, y: a.y + cy * l.v }, st, { part: `level:${l.v}` }), line({ x: a.x + cx * l.v, y: a.y }, { x: a.x + cx * l.v, y: b.y }, st, { part: `time:${l.v}` }));
  }
  if (s.arcs) {
    let prev: Pt[] | null = null;
    // A quarter of an ellipse around the first corner, towards the opposite one.
    const from = cx >= 0 ? (cy >= 0 ? 0 : -Math.PI / 2) : cy >= 0 ? Math.PI / 2 : Math.PI;
    for (const l of levels) {
      if (l.v <= 0) continue;
      const st = strokeAt(l, s);
      const pts = ellipsePts(a, Math.abs(cx * l.v), Math.abs(cy * l.v), 0, from, from + Math.PI / 2);
      if (s.fill) fills.push(poly(prev ? [...pts, ...prev.slice().reverse()] : [...pts, a], { fill: tint(st.color, s.opacity), closed: true }));
      prev = pts;
      lines.push(poly(pts, { stroke: st, part: `arc:${l.v}` }));
    }
  }
  if (s.fans) {
    FANS.forEach(([p, t], i) => {
      const color = s.oneColor ? s.allColor : p === t ? '#2962ff' : ['#9c27b0', '#089981', '#ff9800', '#f23645'][i % 4];
      lines.push(line(a, { x: a.x + cx * t, y: a.y + cy * p }, { color, width: s.levelWidth, dash: s.levelDash }, { part: `fan:${p}/${t}` }));
    });
  }
  if (s.labels) {
    const [p0, p1] = [ctx.p(a.y), ctx.p(b.y)];
    const bars = Math.abs(ctx.index(d.points[1].t) - ctx.index(d.points[0].t));
    const ratio = bars > 0 ? `${ctx.price(Math.abs(p1 - p0) / bars)} / 1` : '';
    if (ratio) lines.push(text(Math.max(a.x, b.x) + 4, Math.max(a.y, b.y), ratio, s.fontSize, ctx.textColor, { h: 'left', v: 'bottom' }));
  }
  return under(fills, lines);
}

const squareTool = (id: string, more: Partial<ToolDef> = {}): ToolDef =>
  base(id, {
    defaults: fibDefaults(cells(), { ...fillLevelDefaults(10), fans: true, arcs: true, labels: true }),
    props: [...levelLineProps, ...levelProps(cells(), { value: false }), flag('fans', 'dr.fans'), flag('arcs', 'dr.arcs'), ...oneColorProps, ...fillLevelProps, flag('labels', 'dr.showLevels'), flag('reverse', 'dr.reverse'), { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize' }],
    geometry: (d, ctx) => gannSquare(d, ctx),
    ...more,
  });

const RATIOS: ReadonlyArray<readonly [number, string, string]> = [
  [1 / 8, '1/8', '#ff9800'],
  [1 / 4, '1/4', '#4caf50'],
  [1 / 3, '1/3', '#089981'],
  [1 / 2, '1/2', '#00bcd4'],
  [1, '1/1', '#2962ff'],
  [2, '2/1', '#9c27b0'],
  [3, '3/1', '#e91e63'],
  [4, '4/1', '#f23645'],
  [8, '8/1', '#787b86'],
];
const fanLevels = makeLevels(RATIOS.map(([v, , c]) => [v, true, c] as const));
const ratioName = (v: number): string => RATIOS.find(([r]) => Math.abs(r - v) < 1e-6)?.[1] ?? levelText(v);

defineTools(
  base('gannbox', {
    defaults: fibDefaults(level01(), { timeLevels: level01(), ...fillLevelDefaults(8), angles: false, labels: true }),
    props: [
      ...levelLineProps,
      ...levelProps(level01(), { group: 'dr.priceLevels' }),
      ...levelProps(level01(), { key: 'timeLevels', group: 'dr.timeLevels' }),
      flag('angles', 'dr.angles'),
      ...oneColorProps,
      ...fillLevelProps,
      flag('labels', 'dr.showLevels'),
      flag('reverse', 'dr.reverse'),
      { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize' },
    ],
    geometry: gannBox,
  }),
  squareTool('gannsquare'),
  // Stays a square on the screen however the scales are changed.
  squareTool('gannfixed', {
    constrain: undefined,
    reach: () => null,
    geometry: (d, ctx) => gannSquare(d, ctx, true),
    handles: (d, ctx) => {
      const [a, b] = d.points.map((p) => toPt(ctx, p));
      return b ? [{ id: 'p0', ...a }, { id: 'p1', ...squareCorner(a, b) }] : [{ id: 'p0', ...a }];
    },
    moveHandle: (d, handle, to, ctx) => ({ points: d.points.map((p, i) => (handle === `p${i}` ? toAnchor(ctx, to) : p)) }),
  }),
  base('gannfan', {
    defaults: fibDefaults(fanLevels, { ...fillLevelDefaults(10), labels: true }),
    props: [...levelLineProps, ...levelProps(fanLevels), ...oneColorProps, ...fillLevelProps, flag('labels', 'dr.showLevels'), { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize' }],
    constrain: angle45,
    handles: undefined,
    moveHandle: undefined,
    reach: undefined,
    menu: undefined,
    geometry: (d, ctx) => {
      const s = styleOf<BoxStyle>(d);
      const [a, b] = d.points.map((p) => toPt(ctx, p));
      if (!b) return [];
      const fills: Shape[] = [];
      const lines: Shape[] = [];
      let prev: Pt | null = null;
      for (const l of activeLevels(s.levels)) {
        const st = strokeAt(l, s);
        // 2/1 rises twice as much in the same time, 1/2 half as much. Steep ones are drawn by their time.
        const p = l.v > 1 ? { x: a.x + (b.x - a.x) / l.v, y: b.y } : { x: b.x, y: a.y + (b.y - a.y) * l.v };
        const far = add(a, mul(sub(p, a), 60));
        if (s.fill && prev) fills.push(poly([a, prev, far], { fill: tint(st.color, s.opacity), closed: true }));
        prev = far;
        lines.push(line(a, p, st, { extB: true, part: `level:${l.v}` }));
        if (s.labels) lines.push(text(p.x, p.y, ratioName(l.v), s.fontSize, st.color, { h: b.x >= a.x ? 'left' : 'right', v: 'bottom', pad: 3 }));
      }
      return under(fills, lines);
    },
  }),
);
