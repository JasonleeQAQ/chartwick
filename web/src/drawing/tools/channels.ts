import type { OptionSpec, Values } from '../../ui/options';
import { withAlpha } from '../../ui/color';
import { angle45 } from '../constrain';
import { barsBetween, lacking, toPt, type GeoCtx } from '../context';
import { add, lerp, mid, sub, type Pt } from '../geometry';
import { activeLevels, fillLevelDefaults, fillLevelProps, levelProps, makeLevels, tint, type Levels } from '../levels';
import type { Anchor, Drawing } from '../model';
import { defineTools, strokeOf, styleOf, type Handle, type Style, type ToolAction, type ToolDef } from '../registry';
import { line, lineText, poly, text, unknown, type Shape, type Stroke } from '../shapes';
import { alignProps, BLUE, extendDefaults, extendProps, fillDefaults, fillProps, fontProps, lineDefaults, lineProps, ORANGE, RED, textDefaults } from '../style';
import { sourceValue } from '../../ui/options';

/** Far enough beyond the pane that a clipped polygon looks endless. */
export function stretch(a: Pt, b: Pt, extA: boolean, extB: boolean, ctx: GeoCtx): [Pt, Pt] {
  const d = sub(b, a);
  const len = Math.hypot(d.x, d.y);
  if (len === 0) return [a, b];
  const far = (ctx.w + ctx.h) * 2 + Math.max(Math.abs(a.x), Math.abs(a.y), Math.abs(b.x), Math.abs(b.y));
  const k = far / len;
  return [extA ? lerp(a, b, -k) : a, extB ? lerp(a, b, 1 + k) : b];
}

/** Filling between two lines, extended like them. */
export function band(a1: Pt, b1: Pt, a2: Pt, b2: Pt, fill: string, extA: boolean, extB: boolean, ctx: GeoCtx): Shape {
  const [p, q] = stretch(a1, b1, extA, extB, ctx);
  const [r, s] = stretch(a2, b2, extA, extB, ctx);
  return poly([p, q, s, r], { closed: true, fill });
}

const boundedUnlessExtended = (d: Drawing): number | null => {
  const s = styleOf(d);
  return s.extendL || s.extendR ? null : 400;
};

interface ChannelStyle extends Style {
  midColor: string;
  midWidth: number;
  midDash: Stroke['dash'];
  middle: boolean;
}

const textOn = (d: Drawing, s: Style, a: Pt, b: Pt): Shape[] =>
  d.text ? [lineText(a, b, d.text, { size: s.fontSize, color: s.textColor || s.color, bold: s.bold, italic: s.italic, h: s.alignH, v: s.alignV })] : [];

const base = (id: string, over: Values, extra: OptionSpec[], more: Partial<ToolDef> & Pick<ToolDef, 'geometry'>): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'lines',
  section: 'dr.section.channels',
  points: 3,
  text: 'label',
  defaults: { ...lineDefaults(), ...extendDefaults, ...fillDefaults(withAlpha(BLUE, 0.15)), ...textDefaults({ alignV: 'top' }), ...over },
  props: [...lineProps, ...extra, ...fillProps, ...extendProps, ...fontProps, ...alignProps],
  constrain: angle45,
  reach: boundedUnlessExtended,
  ...more,
});

/** Second line of a parallel channel: the third point gives its height at the first point's time. */
function parallel(d: Drawing, ctx: GeoCtx): { a: Pt; b: Pt; c: Pt; e: Pt } | null {
  const [a, b, third] = d.points.map((p) => toPt(ctx, p));
  if (!third) return null;
  // Distance measured straight up, so both lines stay parallel on any scale and at any zoom.
  const at = b.x === a.x ? a.y : a.y + ((b.y - a.y) * (third.x - a.x)) / (b.x - a.x);
  const off = { x: 0, y: third.y - at };
  return { a, b, c: add(a, off), e: add(b, off) };
}

const channelHandles = (d: Drawing, ctx: GeoCtx): Handle[] => {
  const q = parallel(d, ctx);
  if (!q) return d.points.map((p, i) => ({ id: `p${i}`, ...toPt(ctx, p) }));
  return [
    { id: 'p0', ...q.a },
    { id: 'p1', ...q.b },
    { id: 'c', ...q.c },
    { id: 'e', ...q.e },
    { id: 'low', ...mid(q.a, q.b), square: true, cursor: 'ns-resize' },
    { id: 'high', ...mid(q.c, q.e), square: true, cursor: 'ns-resize' },
  ];
};

/** All six grips; the third anchor is always kept above or below the first one. */
function moveChannel(d: Drawing, handle: string, to: Pt, ctx: GeoCtx, shift: boolean): Partial<Drawing> {
  const q = parallel(d, ctx);
  if (!q) return {};
  const [A, B] = d.points;
  const off = q.c.y - q.a.y;
  const at = (y: number, t: number): Anchor => ({ t, p: ctx.p(y) });
  const width = (a: Anchor, h: number): Anchor => at(ctx.y(a.p) + h, a.t);
  const free = { t: ctx.t(to.x), p: ctx.p(to.y) };
  if (handle === 'p0' || handle === 'p1') {
    const i = handle === 'p0' ? 0 : 1;
    const pts = angle45([i === 0 ? free : A, i === 1 ? free : B], i, ctx, shift);
    return { points: [pts[0], pts[1], width(pts[0], off)] };
  }
  if (handle === 'c' || handle === 'e') {
    // The dragged corner moves its end of both lines.
    const moved = { t: free.t, p: ctx.p(to.y - off) };
    const pts = handle === 'c' ? [moved, B] : [A, moved];
    return { points: [pts[0], pts[1], width(pts[0], off)] };
  }
  if (handle === 'high') return { points: [A, B, width(A, to.y - mid(q.a, q.b).y)] };
  const dy = to.y - mid(q.a, q.b).y;
  return { points: [at(q.a.y + dy, A.t), at(q.b.y + dy, B.t), at(q.c.y, A.t)] };
}

const CHANNEL_LEVELS = makeLevels([
  [-0.25, false, BLUE],
  [0.25, false, BLUE],
  [0.75, false, BLUE],
  [1.25, false, BLUE],
]);

defineTools(
  base(
    'channel',
    { middle: true, midColor: BLUE, midWidth: 1, midDash: 'dashed', levels: CHANNEL_LEVELS },
    [
      { key: 'middle', label: 'dr.midline', kind: 'bool' },
      { key: 'midColor', label: 'dr.color', kind: 'color', opacity: true, inline: true },
      { key: 'midWidth', label: 'dr.width', kind: 'lineWidth', inline: true },
      { key: 'midDash', label: 'dr.dash', kind: 'lineStyle', inline: true },
      ...levelProps(CHANNEL_LEVELS),
    ],
    {
      geometry: (d, ctx) => {
        const s = styleOf<ChannelStyle & { levels: Levels }>(d);
        const stroke = strokeOf(s);
        const ext = { extA: s.extendL, extB: s.extendR };
        const q = parallel(d, ctx);
        if (!q) {
          const [a, b] = d.points.map((p) => toPt(ctx, p));
          return b ? [line(a, b, stroke, ext)] : [];
        }
        const out: Shape[] = [];
        if (s.fill) out.push(band(q.a, q.b, q.c, q.e, s.fillColor, s.extendL, s.extendR, ctx));
        out.push(line(q.a, q.b, stroke, ext), line(q.c, q.e, stroke, ext));
        if (s.middle) out.push(line(mid(q.a, q.c), mid(q.b, q.e), { color: s.midColor, width: s.midWidth, dash: s.midDash }, ext));
        for (const l of activeLevels(s.levels)) {
          out.push(line(lerp(q.a, q.c, l.v), lerp(q.b, q.e, l.v), { ...stroke, color: l.c, width: 1 }, ext));
        }
        const upper = q.c.y < q.a.y;
        out.push(...textOn(d, s, upper ? q.c : q.a, upper ? q.e : q.b));
        return out;
      },
      handles: channelHandles,
      moveHandle: moveChannel,
      menu: (d) => [
        {
          id: 'middle',
          label: 'dr.midline',
          checked: styleOf<ChannelStyle>(d).middle,
          apply: (x) => ({ style: { ...x.style, middle: !styleOf<ChannelStyle>(x).middle } }),
        },
      ],
    },
  ),
  base('flat', { ...lineDefaults(ORANGE), ...fillDefaults(withAlpha(ORANGE, 0.15)) }, [], {
    geometry: (d, ctx) => {
      const s = styleOf(d);
      const [a, b, c] = d.points.map((p) => toPt(ctx, p));
      const stroke = strokeOf(s);
      const ext = { extA: s.extendL, extB: s.extendR };
      if (!b) return [];
      if (!c) return [line(a, b, stroke, ext)];
      const [l, r] = [
        { x: a.x, y: c.y },
        { x: b.x, y: c.y },
      ];
      return [
        ...(s.fill ? [band(a, b, l, r, s.fillColor, s.extendL, s.extendR, ctx)] : []),
        line(a, b, stroke, ext),
        line(l, r, stroke, ext),
        ...textOn(d, s, a, b),
      ];
    },
    handles: (d, ctx) => {
      const [a, b, c] = d.points.map((p) => toPt(ctx, p));
      return [
        { id: 'p0', ...a },
        ...(b ? [{ id: 'p1', ...b }] : []),
        ...(c ? [{ id: 'p2', x: a.x, y: c.y, cursor: 'ns-resize' }, { id: 'p2b', x: b.x, y: c.y, cursor: 'ns-resize' }] : []),
      ];
    },
    moveHandle: (d, handle, to, ctx, shift) => {
      if (handle.startsWith('p2')) return { points: [d.points[0], d.points[1], { t: d.points[0].t, p: ctx.p(to.y) }] };
      const i = handle === 'p0' ? 0 : 1;
      const pts = d.points.map((p, k) => (k === i ? { t: ctx.t(to.x), p: ctx.p(to.y) } : p));
      return { points: angle45(pts, i, ctx, shift) };
    },
  }),
  base('disjoint', { ...lineDefaults('#089981'), ...fillDefaults(withAlpha('#089981', 0.15)) }, [], {
    // The second line mirrors the first one's slope: together they open or close.
    geometry: (d, ctx) => {
      const s = styleOf(d);
      const [a, b, c] = d.points.map((p) => toPt(ctx, p));
      const stroke = strokeOf(s);
      const ext = { extA: s.extendL, extB: s.extendR };
      if (!b) return [];
      if (!c) return [line(a, b, stroke, ext)];
      const right = { x: b.x, y: c.y };
      const left = { x: a.x, y: c.y + (b.y - a.y) };
      return [
        ...(s.fill ? [band(a, b, left, right, s.fillColor, s.extendL, s.extendR, ctx)] : []),
        line(a, b, stroke, ext),
        line(left, right, stroke, ext),
        ...textOn(d, s, a, b),
      ];
    },
    handles: (d, ctx) => {
      const [a, b, c] = d.points.map((p) => toPt(ctx, p));
      return [
        { id: 'p0', ...a },
        ...(b ? [{ id: 'p1', ...b }] : []),
        ...(c ? [{ id: 'p2', x: b.x, y: c.y, cursor: 'ns-resize' }, { id: 'p3', x: a.x, y: c.y + b.y - a.y, cursor: 'ns-resize' }] : []),
      ];
    },
    moveHandle: (d, handle, to, ctx, shift) => {
      const [A, B] = d.points;
      const slope = ctx.y(B.p) - ctx.y(A.p);
      if (handle === 'p2') return { points: [A, B, { t: B.t, p: ctx.p(to.y) }] };
      if (handle === 'p3') return { points: [A, B, { t: B.t, p: ctx.p(to.y - slope) }] };
      const i = handle === 'p0' ? 0 : 1;
      const pts = d.points.map((p, k) => (k === i ? { t: ctx.t(to.x), p: ctx.p(to.y) } : p));
      return { points: angle45(pts, i, ctx, shift) };
    },
  }),
);

// --- Regression trend -----------------------------------------------------------

interface RegressionStyle extends Style {
  source: string;
  upper: number;
  lower: number;
  useUpper: boolean;
  useLower: boolean;
  useBase: boolean;
  upColor: string;
  downColor: string;
  midColor: string;
  opacity: number;
  pearson: boolean;
}

export interface Regression {
  /** Values at the first and last bar */
  from: number;
  to: number;
  deviation: number;
  r: number;
}

/** Least-squares line through the values, their standard deviation from it and Pearson's r. */
export function regression(values: readonly number[]): Regression | null {
  const n = values.length;
  if (n < 2) return null;
  let [sx, sy, sxy, sxx, syy] = [0, 0, 0, 0, 0];
  values.forEach((v, i) => {
    sx += i;
    sy += v;
    sxy += i * v;
    sxx += i * i;
    syy += v * v;
  });
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  const start = (sy - slope * sx) / n;
  let err = 0;
  values.forEach((v, i) => (err += (v - start - slope * i) ** 2));
  const den = Math.sqrt((n * sxx - sx * sx) * (n * syy - sy * sy));
  return { from: start, to: start + slope * (n - 1), deviation: Math.sqrt(err / n), r: den === 0 ? 0 : (n * sxy - sx * sy) / den };
}

defineTools({
  id: 'regression',
  title: 'tool.regression',
  icon: 'draw-regression',
  group: 'lines',
  section: 'dr.section.channels',
  points: 2,
  defaults: {
    ...lineDefaults(BLUE, 1),
    midColor: RED,
    upColor: BLUE,
    downColor: BLUE,
    source: 'close',
    useUpper: true,
    upper: 2,
    useLower: true,
    useBase: true,
    lower: -2,
    opacity: 15,
    pearson: true,
    ...extendDefaults,
  },
  props: [
    { key: 'source', label: 'dr.source', kind: 'source' },
    { key: 'useUpper', label: 'dr.upperDev', kind: 'bool' },
    { key: 'upper', label: 'dr.upperDev', kind: 'number', step: 0.1, inline: true },
    { key: 'upColor', label: 'dr.color', kind: 'color', opacity: true, inline: true },
    { key: 'useLower', label: 'dr.lowerDev', kind: 'bool' },
    { key: 'lower', label: 'dr.lowerDev', kind: 'number', step: 0.1, inline: true },
    { key: 'downColor', label: 'dr.color', kind: 'color', opacity: true, inline: true },
    { key: 'useBase', label: 'dr.midline', kind: 'bool' },
    { key: 'midColor', label: 'dr.color', kind: 'color', opacity: true, inline: true },
    { key: 'width', label: 'dr.width', kind: 'lineWidth' },
    { key: 'dash', label: 'dr.dash', kind: 'lineStyle', inline: true },
    { key: 'opacity', label: 'dr.background', kind: 'range', min: 0, max: 100 },
    { key: 'pearson', label: 'dr.pearson', kind: 'bool' },
    ...extendProps,
  ],
  geometry: (d, ctx) => {
    const s = styleOf<RegressionStyle>(d);
    const [A, B] = d.points;
    if (!B) return [];
    const lack = lacking(ctx, Math.min(A.t, B.t));
    if (lack) return [unknown(lack, toPt(ctx, A.t < B.t ? A : B), { fontSize: 11, color: s.midColor }, ctx)];
    const { from, to, bars } = barsBetween(ctx, A.t, B.t);
    const fit = regression(bars.map((b) => sourceValue(b, s.source)));
    if (!fit) return [line(toPt(ctx, A), toPt(ctx, B), { ...strokeOf(s), color: s.midColor })];
    const [x0, x1] = [ctx.x(ctx.timeAt(from)), ctx.x(ctx.timeAt(to))];
    const at = (k: number): [Pt, Pt] => [
      { x: x0, y: ctx.y(fit.from + k * fit.deviation) },
      { x: x1, y: ctx.y(fit.to + k * fit.deviation) },
    ];
    const ext = { extA: s.extendL, extB: s.extendR };
    const [m0, m1] = at(0);
    const out: Shape[] = [];
    const side = (k: number, color: string): void => {
      const [a, b] = at(k);
      out.push(band(m0, m1, a, b, tint(color, s.opacity), s.extendL, s.extendR, ctx), line(a, b, { ...strokeOf(s), color }, ext));
    };
    if (s.useUpper) side(s.upper, s.upColor);
    if (s.useLower) side(s.lower, s.downColor);
    if (s.useBase) out.push(line(m0, m1, { ...strokeOf(s), color: s.midColor }, ext));
    if (s.pearson) {
      const low = Math.max(m0.y, at(s.useLower ? s.lower : 0)[0].y);
      out.push(text(x0, low + 4, `R ${fit.r.toFixed(4).replace('-', '−')}`, 11, s.downColor, { v: 'top' }));
    }
    return out;
  },
  handles: (d, ctx) => {
    const [A, B] = d.points;
    if (!B) return [{ id: 'p0', ...toPt(ctx, A) }];
    const s = styleOf<RegressionStyle>(d);
    const { from, to, bars } = barsBetween(ctx, A.t, B.t);
    const fit = lacking(ctx, Math.min(A.t, B.t)) ? null : regression(bars.map((b) => sourceValue(b, s.source)));
    if (!fit) return d.points.map((p, i) => ({ id: `p${i}`, ...toPt(ctx, p) }));
    const first = A.t <= B.t ? ['p0', 'p1'] : ['p1', 'p0'];
    return [
      { id: first[0], x: ctx.x(ctx.timeAt(from)), y: ctx.y(fit.from), cursor: 'ew-resize' },
      { id: first[1], x: ctx.x(ctx.timeAt(to)), y: ctx.y(fit.to), cursor: 'ew-resize' },
    ];
  },
});

// --- Pitchforks -------------------------------------------------------------------

export type ForkKind = 'original' | 'schiff' | 'modified' | 'inside';
interface ForkStyle extends Style {
  kind: ForkKind;
  levels: Levels;
  medianColor: string;
  opacity: number;
}

const FORK_LEVELS = makeLevels([
  [0.25, false, ORANGE],
  [0.382, false, '#4caf50'],
  [0.5, true, '#4caf50'],
  [0.618, false, '#089981'],
  [0.75, false, '#00bcd4'],
  [1, true, BLUE],
  [1.5, false, '#9c27b0'],
  [1.75, false, '#e91e63'],
  [2, false, RED],
]);

/** Where the median line starts and the point it runs through. */
export function forkBase(kind: ForkKind, a: Pt, b: Pt, c: Pt): { from: Pt; through: Pt } {
  const m = mid(b, c);
  switch (kind) {
    case 'schiff':
      return { from: { x: a.x, y: (a.y + b.y) / 2 }, through: m };
    case 'modified':
      return { from: mid(a, b), through: m };
    case 'inside': {
      // The median keeps the direction from A's half-way point to the middle of B–C, but starts at that middle.
      const half = mid(a, b);
      return { from: m, through: add(m, sub(m, half)) };
    }
    default:
      return { from: a, through: m };
  }
}

const FORK_IDS: Record<ForkKind, string> = { original: 'pitchfork', schiff: 'schiff', modified: 'schiff2', inside: 'insidefork' };

const forkMenu = (d: Drawing): ToolAction[] => [
  {
    id: 'fork',
    label: 'dr.fork.type',
    icon: 'draw-pitchfork',
    submenu: (Object.keys(FORK_IDS) as ForkKind[]).map((kind) => ({
      id: `fork.${kind}`,
      label: `tool.${FORK_IDS[kind]}`,
      checked: styleOf<ForkStyle>(d).kind === kind,
      apply: (x) => ({ tool: FORK_IDS[kind], style: { ...x.style, kind: undefined } }),
    })),
  },
];

const fork = (kind: ForkKind): ToolDef => ({
  id: FORK_IDS[kind],
  title: `tool.${FORK_IDS[kind]}`,
  icon: `draw-${FORK_IDS[kind]}`,
  group: 'lines',
  section: 'dr.section.forks',
  points: 3,
  defaults: { ...lineDefaults(RED, 1), kind, medianColor: RED, levels: FORK_LEVELS, ...fillLevelDefaults(), extendL: false },
  props: [
    { key: 'medianColor', label: 'dr.median', kind: 'color', opacity: true },
    { key: 'width', label: 'dr.width', kind: 'lineWidth', inline: true },
    { key: 'dash', label: 'dr.dash', kind: 'lineStyle', inline: true },
    { key: 'extendL', label: 'dr.extendFork', kind: 'bool' },
    ...levelProps(FORK_LEVELS),
    ...fillLevelProps,
  ],
  geometry: (d, ctx) => {
    const s = styleOf<ForkStyle>(d);
    const [a, b, c] = d.points.map((p) => toPt(ctx, p));
    const stroke = strokeOf(s);
    if (!b) return [];
    if (!c) return [line(a, b, { ...stroke, color: s.medianColor })];
    const { from, through } = forkBase(s.kind, a, b, c);
    const dir = sub(through, from);
    const m = mid(b, c);
    const out: Shape[] = [];
    let [up, down] = [m, m];
    for (const l of activeLevels(s.levels)) {
      const [u, v] = [lerp(m, b, l.v), lerp(m, c, l.v)];
      if (s.fill) {
        const color = tint(l.c, s.opacity);
        out.push(band(up, add(up, dir), u, add(u, dir), color, false, true, ctx), band(down, add(down, dir), v, add(v, dir), color, false, true, ctx));
      }
      [up, down] = [u, v];
      const look = { ...stroke, color: l.c };
      out.push(line(u, add(u, dir), look, { extA: s.extendL, extB: true }), line(v, add(v, dir), look, { extA: s.extendL, extB: true }));
    }
    const median = { ...stroke, color: s.medianColor };
    out.push(line(from, through, median, { extB: true }), line(b, c, median));
    if (s.kind !== 'original') out.push(line(a, b, { ...median, dash: 'dotted' }, { hit: false }));
    return out;
  },
  menu: forkMenu,
});

defineTools(fork('original'), fork('schiff'), fork('modified'), fork('inside'));
