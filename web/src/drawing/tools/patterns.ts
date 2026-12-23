import { t } from '../../core/i18n';
import type { OptionSpec, Values } from '../../ui/options';
import { withAlpha } from '../../ui/color';
import { anglePath } from '../constrain';
import { toPt, type GeoCtx } from '../context';
import { crossing, mid, type Pt } from '../geometry';
import type { Anchor, Drawing } from '../model';
import { defineTools, strokeOf, styleOf, type Style, type ToolDef } from '../registry';
import { line, poly, text, type Shape } from '../shapes';
import { BLUE, fillDefaults, fillProps, GREEN, lineDefaults, lineProps, PURPLE } from '../style';

interface PatternStyle extends Style {
  labels: boolean;
}

const defaults = (color: string, over: Values = {}): Values => ({ ...lineDefaults(color, 2), ...fillDefaults(withAlpha(color, 0.2)), labels: true, fontSize: 12, bold: false, ...over });
const props: OptionSpec[] = [
  ...lineProps,
  ...fillProps,
  { key: 'labels', label: 'dr.showLevels', kind: 'bool' },
  { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize', inline: true },
  { key: 'bold', label: 'dr.bold', kind: 'bool' },
];

const style = (d: Drawing): PatternStyle => styleOf<PatternStyle>(d);
const pointsOf = (d: Drawing, ctx: GeoCtx): Pt[] => d.points.map((p) => toPt(ctx, p));

/** Length of the price move c→d in terms of the move a→b. */
export function ratio(a: Anchor | undefined, b: Anchor | undefined, c: Anchor | undefined, d: Anchor | undefined): string {
  if (!a || !b || !c || !d || a.p === b.p) return '';
  return (Math.abs(d.p - c.p) / Math.abs(b.p - a.p)).toFixed(3);
}

/** The name of a corner stands outside of the zigzag: above a high, below a low. */
export function cornerLabels(pts: readonly Pt[], names: readonly string[], s: Pick<PatternStyle, 'color' | 'fontSize' | 'bold'>, ctx: GeoCtx, boxed = true): Shape[] {
  return pts.flatMap((p, i): Shape[] => {
    if (!names[i]) return [];
    const near = [pts[i - 1], pts[i + 1]].filter((q) => q !== undefined);
    const high = near.length > 0 && near.reduce((sum, q) => sum + q.y, 0) / near.length > p.y;
    const at = { h: 'center', v: high ? 'bottom' : 'top', part: 'label' } as const;
    return [text(p.x, p.y + (high ? -7 : 7), names[i], s.fontSize, boxed ? '#ffffff' : s.color || ctx.textColor, { ...at, bold: s.bold, ...(boxed ? { bg: withAlpha(s.color, 1), pad: 3, radius: 3 } : {}) })];
  });
}

/** Dotted line between two corners with a ratio in its middle. */
function link(a: Pt | undefined, b: Pt | undefined, value: string, s: PatternStyle): Shape[] {
  if (!a || !b) return [];
  const m = mid(a, b);
  const out: Shape[] = [line(a, b, { color: s.color, width: 1, dash: 'dotted' })];
  if (value && s.labels) out.push(text(m.x, m.y, value, s.fontSize, '#ffffff', { h: 'center', v: 'middle', bg: withAlpha(s.color, 1), pad: 3, radius: 3 }));
  return out;
}

const area = (pts: ReadonlyArray<Pt | undefined>, s: PatternStyle): Shape[] => {
  const all = pts.filter((p) => p !== undefined);
  return s.fill && all.length === pts.length ? [poly(all, { fill: s.fillColor, closed: true })] : [];
};
const zigzag = (pts: readonly Pt[], s: PatternStyle): Shape[] => pts.slice(1).map((p, i) => line(pts[i], p, strokeOf(s), { part: `leg:${i}` }));

const pattern = (id: string, points: number, color: string, geometry: ToolDef['geometry'], more: Partial<ToolDef> = {}): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'patterns',
  section: 'dr.section.patterns',
  points,
  defaults: defaults(color),
  props,
  constrain: anglePath,
  reach: () => 60,
  geometry,
  ...more,
});

/** Five corners. The two harmonic patterns differ only in what their ratios refer to. */
const harmonic = (cypher: boolean): ToolDef['geometry'] => (d, ctx) => {
  const s = style(d);
  const [x, a, b, c, e] = pointsOf(d, ctx);
  const [X, A, B, C, D] = d.points;
  return [
    ...area([x, a, b], s),
    ...area([b, c, e], s),
    ...link(x, b, ratio(X, A, A, B), s),
    ...link(a, c, cypher ? ratio(X, A, X, C) : ratio(A, B, B, C), s),
    ...link(b, e, cypher ? '' : ratio(B, C, C, D), s),
    ...link(x, e, cypher ? ratio(X, C, C, D) : ratio(X, A, A, D), s),
    ...zigzag(pointsOf(d, ctx), s),
    ...cornerLabels(pointsOf(d, ctx), ['X', 'A', 'B', 'C', 'D'], s, ctx),
  ];
};

function headAndShoulders(d: Drawing, ctx: GeoCtx): Shape[] {
  const s = style(d);
  const pts = pointsOf(d, ctx);
  const [start, left, v1, head, v2, right, end] = pts;
  const fills: Shape[] = [];
  const lines: Shape[] = [];
  if (v2) {
    // The neckline runs through both valleys, from where the first leg crosses it to where the last one does.
    const from = crossing(v1, v2, start, left) ?? v1;
    const to = (right && end && crossing(v1, v2, right, end)) || v2;
    fills.push(...area([from, left, v1], s), ...area([v1, head, v2], s));
    if (end) fills.push(...area([v2, right, to], s));
    lines.push(line(from, to, { color: s.color, width: s.width, dash: 'dashed' }, { part: 'neck' }));
  }
  const names = ['', t('dr.pat.left'), '', t('dr.pat.head'), '', t('dr.pat.right'), ''];
  return [...fills, ...lines, ...zigzag(pts, s), ...(s.labels ? cornerLabels(pts, names, s, ctx) : [])];
}

defineTools(
  pattern('xabcd', 5, BLUE, harmonic(false)),
  pattern('cypher', 5, BLUE, harmonic(true)),
  pattern('headshoulders', 7, GREEN, headAndShoulders),
  pattern('abcd', 4, GREEN, (d, ctx) => {
    const s = style(d);
    const pts = pointsOf(d, ctx);
    const [A, B, C, D] = d.points;
    return [...link(pts[0], pts[2], ratio(A, B, B, C), s), ...link(pts[1], pts[3], ratio(B, C, C, D), s), ...zigzag(pts, s), ...cornerLabels(pts, ['A', 'B', 'C', 'D'], s, ctx)];
  }, { props: props.filter((p) => p.key !== 'fill' && p.key !== 'fillColor') }),
  pattern('tripattern', 4, PURPLE, (d, ctx) => {
    const s = style(d);
    const pts = pointsOf(d, ctx);
    const [a, b, c, e] = pts;
    const out: Shape[] = [];
    if (e) {
      // Both sides go on to where they meet, if that is ahead; otherwise they end at the last corner.
      const tip = crossing(a, c, b, e);
      const ahead = tip !== null && tip.x > Math.max(c.x, e.x);
      const at = (p: Pt, q: Pt, x: number): Pt => ({ x, y: q.x === p.x ? q.y : p.y + ((q.y - p.y) * (x - p.x)) / (q.x - p.x) });
      const last = Math.max(c.x, e.x);
      const [u, l] = ahead ? [tip, tip] : [at(a, c, last), at(b, e, last)];
      out.push(...area(ahead ? [a, tip, b] : [a, u, l, b], s), line(a, u, strokeOf(s), { part: 'side' }), line(b, l, strokeOf(s), { part: 'side' }));
    }
    return [...out, ...zigzag(pts, s), ...cornerLabels(pts, ['A', 'B', 'C', 'D'], s, ctx)];
  }, { reach: () => null }),
  pattern('threedrives', 7, PURPLE, (d, ctx) => {
    const s = style(d);
    const pts = pointsOf(d, ctx);
    const q = d.points;
    return [
      ...link(pts[1], pts[3], ratio(q[1], q[2], q[2], q[3]), s),
      ...link(pts[3], pts[5], ratio(q[3], q[4], q[4], q[5]), s),
      ...zigzag(pts, s),
      ...cornerLabels(pts, ['', '1', '', '2', '', '3', ''], s, ctx),
    ];
  }, { props: props.filter((p) => p.key !== 'fill' && p.key !== 'fillColor') }),
);
