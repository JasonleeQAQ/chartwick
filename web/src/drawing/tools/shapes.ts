import type { OptionSpec, Values } from '../../ui/options';
import { withAlpha } from '../../ui/color';
import { angle45, anglePath, roundEllipse, square } from '../constrain';
import { toPt, type GeoCtx } from '../context';
import { add, boundsOf, controlThrough, cubicPts, dist, ellipsePts, mid, mul, normal, offsetFromLine, quadPts, smoothPts, sub, type Pt } from '../geometry';
import type { Drawing } from '../model';
import { defineTools, strokeOf, styleOf, type Handle, type Style, type ToolDef } from '../registry';
import { line, poly, rect, text, type Cap, type PolyShape, type Shape } from '../shapes';
import { alignProps, BLUE, capProps, extendDefaults, extendProps, fillDefaults, fillProps, fontProps, GREEN, lineDefaults, lineProps, ORANGE, PURPLE, RED, textDefaults } from '../style';
import { stretch } from './channels';
import { arrowLine } from './lines';

const boxText = (d: Drawing, s: Style & { wrap?: boolean }, a: Pt, b: Pt): Shape[] => {
  if (!d.text) return [];
  const [x0, x1] = a.x < b.x ? [a.x, b.x] : [b.x, a.x];
  const [y0, y1] = a.y < b.y ? [a.y, b.y] : [b.y, a.y];
  const gap = 6;
  const x = s.alignH === 'left' ? x0 + gap : s.alignH === 'right' ? x1 - gap : (x0 + x1) / 2;
  const y = s.alignV === 'top' ? y0 + gap : s.alignV === 'bottom' ? y1 - gap : (y0 + y1) / 2;
  return [
    text(x, y, d.text, s.fontSize, s.textColor || s.color, {
      h: s.alignH,
      v: s.alignV,
      bold: s.bold,
      italic: s.italic,
      wrap: s.wrap === false ? undefined : Math.max(40, x1 - x0 - 2 * gap),
      part: 'text',
    }),
  ];
};

const shape = (id: string, color: string, more: Partial<ToolDef> & Pick<ToolDef, 'geometry' | 'points'>, over: Values = {}, extra: OptionSpec[] = []): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'shapes',
  section: 'dr.section.shapes',
  defaults: { ...lineDefaults(color, 2), ...fillDefaults(withAlpha(color, 0.2)), ...textDefaults(), ...over },
  props: [...lineProps, ...fillProps, ...extra, ...fontProps, ...alignProps],
  text: 'label',
  reach: () => 60,
  ...more,
});

/** Anchors where they really are, also between two bars. */
const exactPts = (d: Drawing, ctx: GeoCtx): Pt[] => d.points.map((p) => ({ x: ctx.xf(p.t), y: ctx.y(p.p) }));

const outline = (pts: Pt[], s: Style, closed = true): PolyShape => poly(pts, { closed, stroke: strokeOf(s), fill: s.fill ? s.fillColor : undefined });
const oval = (c: Pt, rx: number, ry: number, rot: number, s: Style): Shape => ({ ...outline(ellipsePts(c, rx, ry, rot), s), oval: { c, rx, ry, rot } });
const guide = (a: Pt, b: Pt, s: Style): Shape[] => [line(a, b, strokeOf(s))];

// --- Rectangle: four corners and four sides ------------------------------------------

const BOX: ReadonlyArray<[id: string, x: 0 | 1 | -1, y: 0 | 1 | -1, cursor: string]> = [
  ['00', 0, 0, 'nwse-resize'],
  ['10', 1, 0, 'nesw-resize'],
  ['11', 1, 1, 'nwse-resize'],
  ['01', 0, 1, 'nesw-resize'],
  ['n0', -1, 0, 'ns-resize'],
  ['n1', -1, 1, 'ns-resize'],
  ['0n', 0, -1, 'ew-resize'],
  ['1n', 1, -1, 'ew-resize'],
];

/** Grips for a box between the first two anchors. 0/1 = which anchor gives the coordinate, −1 = the middle. */
export const boxHandles: NonNullable<ToolDef['handles']> = (d, ctx) => {
  const [a, b] = d.points.map((p) => toPt(ctx, p));
  if (!b) return [{ id: 'p0', ...a }];
  const pick = (k: number, u: number, v: number): number => (k < 0 ? (u + v) / 2 : k === 0 ? u : v);
  return BOX.map(([id, x, y, cursor]): Handle => ({
    id,
    x: pick(x, a.x, b.x),
    y: pick(y, a.y, b.y),
    square: x < 0 || y < 0,
    cursor: x >= 0 && y >= 0 && (x === y) !== a.x < b.x === a.y < b.y ? (cursor === 'nwse-resize' ? 'nesw-resize' : 'nwse-resize') : cursor,
  }));
};

export const moveBoxHandle: NonNullable<ToolDef['moveHandle']> = (d, handle, to, ctx, shift) => {
  const grip = BOX.find(([id]) => id === handle);
  const pts = d.points.map((p) => ({ ...p }));
  if (!grip) return {};
  const [, x, y] = grip;
  if (x >= 0) pts[x].t = ctx.t(to.x);
  if (y >= 0) pts[y].p = ctx.p(to.y);
  if (!shift || x < 0 || y < 0) return { points: pts };
  // Square: handled as if the dragged corner were an anchor and the opposite corner the other.
  const corner = { t: pts[x].t, p: pts[y].p };
  const other = { t: pts[1 - x].t, p: pts[1 - y].p };
  const q = square([other, corner], 1, ctx, true)[1];
  pts[x].t = q.t;
  pts[y].p = q.p;
  return { points: pts };
};

interface RectStyle extends Style {
  middle: boolean;
  midColor: string;
  midDash: Style['dash'];
  wrap: boolean;
}

defineTools(
  shape(
    'rectangle',
    PURPLE,
    {
      points: 2,
      keys: ['Alt+Shift+R'],
      constrain: square,
      reach: (d) => (styleOf(d).extendL || styleOf(d).extendR ? null : 60),
      handles: boxHandles,
      moveHandle: moveBoxHandle,
      geometry: (d, ctx) => {
        const s = styleOf<RectStyle>(d);
        let [a, b] = d.points.map((p) => toPt(ctx, p));
        if (!b) return [];
        if (a.x > b.x) [a, b] = [{ x: b.x, y: a.y }, { x: a.x, y: b.y }];
        if (s.extendL) a = { x: Math.min(a.x, -60), y: a.y };
        if (s.extendR) b = { x: Math.max(b.x, ctx.w + 60), y: b.y };
        const out: Shape[] = [rect(a, b, { stroke: strokeOf(s), fill: s.fill ? s.fillColor : undefined })];
        const y = (a.y + b.y) / 2;
        if (s.middle) out.push(line({ x: a.x, y }, { x: b.x, y }, { color: s.midColor, width: 1, dash: s.midDash }));
        const inside = { l: Math.max(a.x, s.extendL ? 0 : a.x), r: Math.min(b.x, s.extendR ? ctx.w : b.x) };
        out.push(...boxText(d, s, { x: inside.l, y: a.y }, { x: inside.r, y: b.y }));
        return out;
      },
    },
    { ...extendDefaults, middle: false, midColor: PURPLE, midDash: 'dashed', wrap: true },
    [
      { key: 'middle', label: 'dr.midline', kind: 'bool' },
      { key: 'midColor', label: 'dr.color', kind: 'color', opacity: true, inline: true },
      { key: 'midDash', label: 'dr.dash', kind: 'lineStyle', inline: true },
      ...extendProps,
      { key: 'wrap', label: 'dr.wrap', kind: 'bool' },
    ],
  ),
  shape('rotated', ORANGE, {
    points: 3,
    exact: true,
    constrain: angle45,
    reach: () => 'own',
    geometry: (d, ctx) => {
      const s = styleOf(d);
      const [a, b, c] = exactPts(d, ctx);
      if (!b) return [];
      if (!c) return guide(a, b, s);
      const off = mul(normal(a, b), offsetFromLine(c, a, b));
      return [outline([add(a, off), add(b, off), sub(b, off), sub(a, off)], s), ...boxText(d, s, a, b)];
    },
    handles: (d, ctx) => {
      const [a, b, c] = exactPts(d, ctx);
      const out: Handle[] = [{ id: 'p0', ...a }];
      if (b) out.push({ id: 'p1', ...b });
      if (!c) return out;
      const off = mul(normal(a, b), offsetFromLine(c, a, b));
      return [...out, { id: 'p2', ...add(mid(a, b), off), square: true }, { id: 'p2b', ...sub(mid(a, b), off), square: true }];
    },
    moveHandle: (d, handle, to, ctx, shift) => sideHandle(d, handle, to, ctx, shift),
  }),
  shape('ellipse', RED, {
    points: 3,
    constrain: roundEllipse,
    exact: true,
    geometry: (d, ctx) => {
      const s = styleOf(d);
      const [a, b, c] = exactPts(d, ctx);
      if (!b) return [];
      if (!c) return guide(a, b, s);
      const m = mid(a, b);
      const r = Math.abs(offsetFromLine(c, a, b));
      const half = dist(a, b) / 2;
      const inner = { x: half * 0.7, y: r * 0.7 };
      return [
        oval(m, half, r, Math.atan2(b.y - a.y, b.x - a.x), s),
        ...boxText(d, s, { x: m.x - Math.max(inner.x, 30), y: m.y - inner.y }, { x: m.x + Math.max(inner.x, 30), y: m.y + inner.y }),
      ];
    },
    handles: (d, ctx) => {
      const [a, b, c] = exactPts(d, ctx);
      if (!c) return [a, b].filter(Boolean).map((p, i) => ({ id: `p${i}`, ...p }));
      const off = mul(normal(a, b), offsetFromLine(c, a, b));
      return [
        { id: 'p0', ...a },
        { id: 'p1', ...b },
        { id: 'p2', ...add(mid(a, b), off) },
        { id: 'p2b', ...sub(mid(a, b), off) },
      ];
    },
    moveHandle: (d, handle, to, ctx, shift) => sideHandle(d, handle, to, ctx, shift),
    reach: () => 'own',
  }),
  shape('circle', ORANGE, {
    points: 2,
    exact: true,
    reach: () => 'own',
    geometry: (d, ctx) => {
      const s = styleOf(d);
      const [c, e] = exactPts(d, ctx);
      if (!e) return [];
      const r = dist(c, e);
      return [oval(c, r, r, 0, s), ...boxText(d, s, { x: c.x - r * 0.7, y: c.y - r * 0.7 }, { x: c.x + r * 0.7, y: c.y + r * 0.7 })];
    },
  }),
  shape('triangle', GREEN, {
    points: 3,
    constrain: anglePath,
    geometry: (d, ctx) => {
      const s = styleOf(d);
      const pts = d.points.map((p) => toPt(ctx, p));
      return pts.length < 3 ? (pts[1] ? guide(pts[0], pts[1], s) : []) : [outline(pts, s)];
    },
    text: undefined,
    props: [...lineProps, ...fillProps],
  }),
);

/** Grips of tools whose third anchor sets the distance from the axis between the first two. */
function sideHandle(d: Drawing, handle: string, to: Pt, ctx: GeoCtx, shift: boolean): Partial<Drawing> {
  const at = { t: ctx.tf(to.x), p: ctx.p(to.y) };
  const old = exactPts(d, ctx);
  if (handle.startsWith('p2')) {
    // The grip opposite the anchor moves it as a mirror image, so it stays under the pointer.
    const q = handle === 'p2b' ? sub(add(old[0], old[1]), to) : to;
    const third = { t: ctx.tf(q.x), p: ctx.p(q.y) };
    return { points: roundEllipse([d.points[0], d.points[1], third], 2, ctx, shift && d.tool === 'ellipse') };
  }
  const i = handle === 'p0' ? 0 : 1;
  const points = angle45(d.points.map((p, k) => (k === i ? { t: ctx.t(to.x), p: at.p } : p)), i, ctx, shift);
  if (!old[2]) return { points };
  // Keep the width while the axis turns.
  const [a, b] = points.map((p) => ({ x: ctx.xf(p.t), y: ctx.y(p.p) }));
  const side = add(mid(a, b), mul(normal(a, b), offsetFromLine(old[2], old[0], old[1])));
  return { points: [points[0], points[1], { t: ctx.tf(side.x), p: ctx.p(side.y) }] };
}

// --- Many points ------------------------------------------------------------------------

interface PathStyle extends Style {
  capA: Cap;
  capB: Cap;
  closed: boolean;
}

defineTools(
  shape(
    'polyline',
    BLUE,
    {
      points: 'path',
      constrain: anglePath,
      text: undefined,
      props: [...lineProps, ...fillProps, { key: 'closed', label: 'dr.closed', kind: 'bool' }],
      geometry: (d, ctx) => {
        const s = styleOf<PathStyle>(d);
        const pts = d.points.map((p) => toPt(ctx, p));
        return pts.length < 2 ? [] : [poly(pts, { closed: s.closed && pts.length > 2, stroke: strokeOf(s), fill: s.closed && s.fill ? s.fillColor : undefined })];
      },
      menu: (d) => [
        {
          id: 'closed',
          label: 'dr.closed',
          checked: styleOf<PathStyle>(d).closed,
          apply: (x) => ({ style: { ...x.style, closed: !styleOf<PathStyle>(x).closed } }),
        },
      ],
    },
    { closed: false },
  ),
  shape(
    'path',
    BLUE,
    {
      points: 'path',
      constrain: anglePath,
      text: undefined,
      props: [...lineProps, ...capProps],
      geometry: (d, ctx) => {
        const s = styleOf<PathStyle>(d);
        const pts = d.points.map((p) => toPt(ctx, p));
        return pts.length < 2 ? [] : [poly(pts, { stroke: strokeOf(s), capA: s.capA, capB: s.capB })];
      },
    },
    { fill: false, capA: 'none', capB: 'arrow' },
  ),
);

// --- Curves ------------------------------------------------------------------------------

interface CurveStyle extends PathStyle {
  extendL: boolean;
  extendR: boolean;
}

const curveProps = [...lineProps, ...fillProps, ...extendProps, ...capProps];

/** The curve plus straight tails where it is extended. */
function withTails(pts: Pt[], s: CurveStyle, ctx: GeoCtx): Shape[] {
  const out: Shape[] = [poly(pts, { stroke: strokeOf(s), fill: s.fill ? s.fillColor : undefined, capA: s.capA, capB: s.capB })];
  const n = pts.length;
  if (s.extendL) out.push(line(pts[0], stretch(pts[0], pts[1], true, false, ctx)[0], strokeOf(s)));
  if (s.extendR) out.push(line(pts[n - 1], stretch(pts[n - 2], pts[n - 1], false, true, ctx)[1], strokeOf(s)));
  return out;
}

const curve = (id: string, points: number, color: string, make: (p: Pt[]) => Pt[]): ToolDef =>
  shape(
    id,
    color,
    {
      points,
      exact: true,
      text: undefined,
      props: curveProps,
      reach: (d) => (styleOf(d).extendL || styleOf(d).extendR ? null : 'own'),
      geometry: (d, ctx) => {
        const s = styleOf<CurveStyle>(d);
        const p = exactPts(d, ctx);
        return p.length < 2 ? [] : p.length < points ? guide(p[0], p[1], s) : withTails(make(p), s, ctx);
      },
    },
    { fill: false, ...extendDefaults, capA: 'none', capB: 'none' },
  );

/** The curves are placed with two clicks; the bends start a quarter of the length off the straight line. */
const bend = (a: { t: number; p: number }, b: { t: number; p: number }, k: number, side: number, ctx: GeoCtx): { t: number; p: number } => {
  const [u, v] = [
    { x: ctx.xf(a.t), y: ctx.y(a.p) },
    { x: ctx.xf(b.t), y: ctx.y(b.p) },
  ];
  const at = add(add(u, mul(sub(v, u), k)), mul(normal(u, v), side * dist(u, v) * 0.25));
  return { t: ctx.tf(at.x), p: ctx.p(at.y) };
};

defineTools(
  shape('arc', GREEN, {
    points: 3,
    exact: true,
    text: undefined,
    props: [...lineProps, ...fillProps],
    reach: () => 'own',
    // Anchors: both ends, then the highest point of the bow.
    geometry: (d, ctx) => {
      const s = styleOf(d);
      const [a, b, c] = exactPts(d, ctx);
      if (!b) return [];
      if (!c) return guide(a, b, s);
      return [poly(bow(a, b, c), { stroke: strokeOf(s), fill: s.fill ? s.fillColor : undefined })];
    },
  }),
  { ...curve('curve', 3, BLUE, ([a, b, c]) => quadPts(a, controlThrough(a, c, b), b)), points: 2, complete: (p, ctx) => [p[0], p[1], bend(p[0], p[1], 0.5, 1, ctx)] },
  {
    ...curve('doublecurve', 4, RED, ([a, b, c1, c2]) => cubicPts(a, c1, c2, b)),
    points: 2,
    complete: (p, ctx) => [p[0], p[1], bend(p[0], p[1], 0.25, 1, ctx), bend(p[0], p[1], 0.75, -1, ctx)],
  },
);

/** Half an ellipse over a–b whose top lies as far from the line as c does. */
function bow(a: Pt, b: Pt, c: Pt): Pt[] {
  const h = offsetFromLine(c, a, b);
  const rot = Math.atan2(b.y - a.y, b.x - a.x);
  // From b back to a would turn the fill inside out for one side, so the half is chosen by the sign.
  return ellipsePts(mid(a, b), dist(a, b) / 2, Math.abs(h), rot, Math.PI, h >= 0 ? 0 : 2 * Math.PI);
}

// --- Freehand ------------------------------------------------------------------------------

const freehand = (id: string, color: string, width: number, over: Values): ToolDef =>
  shape(
    id,
    color,
    {
      points: 'freehand',
      section: 'dr.section.brushes',
      exact: true,
      text: undefined,
      props:
        id === 'brush'
          ? [...lineProps, ...fillProps, ...capProps]
          : [
              { key: 'color', label: 'dr.line', kind: 'color', opacity: true },
              { key: 'width', label: 'dr.width', kind: 'range', min: 5, max: 40 },
            ],
      handles: () => [],
      geometry: (d, ctx) => {
        const s = styleOf<PathStyle>(d);
        const pts = exactPts(d, ctx);
        if (pts.length === 1) return [poly(ellipsePts(pts[0], s.width, s.width), { closed: true, fill: s.color })];
        // A stroke squeezed to a few pixels needs no curve.
        const b = boundsOf(pts);
        const smooth = b.x1 - b.x0 + b.y1 - b.y0 > 12 ? smoothPts(pts) : pts;
        return [poly(smooth, { stroke: strokeOf(s), fill: s.fill ? s.fillColor : undefined, capA: s.capA, capB: s.capB })];
      },
    },
    { width, fill: false, capA: 'none', capB: 'none', ...over },
  );

defineTools(freehand('brush', '#00bcd4', 2, { fillColor: withAlpha('#00bcd4', 0.2) }), freehand('highlighter', withAlpha(RED, 0.2), 20, {}), arrowLine());
