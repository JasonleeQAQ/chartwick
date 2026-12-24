import type { OptionSpec, Values } from '../../ui/options';
import { contrastText } from '../../ui/contrast';
import { toPt, type GeoCtx } from '../context';
import { clipLine, dist, type Pt } from '../geometry';
import type { Drawing } from '../model';
import { defineTools, styleOf, type Style, type ToolDef } from '../registry';
import { layoutText, line, poly, text, type Shape, type TextShape } from '../shapes';
import { BLUE, fontProps, GREEN, textDefaults } from '../style';

export interface BoxStyle extends Style {
  bg: boolean;
  bgColor: string;
  border: boolean;
  borderColor: string;
  wrap: boolean;
  wrapWidth: number;
  emoji: string;
}

const boxProps: OptionSpec[] = [
  { key: 'bg', label: 'dr.background', kind: 'bool' },
  { key: 'bgColor', label: 'dr.fill', kind: 'color', opacity: true, inline: true },
  { key: 'border', label: 'dr.border', kind: 'bool' },
  { key: 'borderColor', label: 'dr.color', kind: 'color', opacity: true, inline: true },
];
const wrapProps: OptionSpec[] = [
  { key: 'wrap', label: 'dr.wrap', kind: 'bool' },
  { key: 'wrapWidth', label: 'dr.wrapWidth', kind: 'int', min: 40, max: 1200, unit: 'px', inline: true, when: (v) => v.wrap === true },
];
const boxDefaults = (over: Values = {}): Values => ({
  ...textDefaults({ alignH: 'left' }),
  bg: false,
  bgColor: 'rgba(91, 156, 246, 0.25)',
  border: false,
  borderColor: '#787b86',
  wrap: false,
  wrapWidth: 200,
  ...over,
});

const box = (d: Drawing, at: Pt, s: BoxStyle, ctx: GeoCtx, more: Partial<TextShape> = {}): TextShape =>
  text(at.x, at.y, d.text || (ctx.active ? '…' : ''), s.fontSize, s.textColor || ctx.textColor, {
    bold: s.bold,
    italic: s.italic,
    align: s.alignH,
    bg: s.bg ? s.bgColor : undefined,
    border: s.border ? s.borderColor : undefined,
    pad: s.bg || s.border ? 8 : 3,
    radius: 4,
    wrap: s.wrap ? s.wrapWidth : undefined,
    part: 'text',
    ...more,
  });

const base = (id: string, more: Partial<ToolDef> & Pick<ToolDef, 'geometry'>, defaults: Values, props: OptionSpec[]): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'text',
  section: 'dr.section.text',
  points: 1,
  text: 'body',
  defaults,
  props,
  reach: () => 700,
  ...more,
});

const alignText: OptionSpec = {
  key: 'alignH',
  label: 'dr.alignH',
  kind: 'select',
  choices: ['left', 'center', 'right'].map((v) => ({ value: v, label: `dr.align.${v}` })),
};
const textProps = [...fontProps, alignText, ...boxProps, ...wrapProps];
const onScreen = (d: Drawing, ctx: GeoCtx): Pt => ({ x: d.points[0].t * ctx.w, y: d.points[0].p * ctx.h });

// --- Notes: a symbol that shows its text while it is pointed at or selected ------------

const NOTE = 'M5 3h14a2 2 0 0 1 2 2v10l-6 6H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M15 21v-4a2 2 0 0 1 2-2h4 M7.5 8.5h9 M7.5 12h6';
const PIN = 'M12 22s7-7.2 7-12.4A7 7 0 0 0 5 9.6C5 14.8 12 22 12 22z';

interface NoteStyle extends BoxStyle {
  symbolColor: string;
}

const noteShapes = (d: Drawing, at: Pt, ctx: GeoCtx, pin: boolean): Shape[] => {
  const s = styleOf<NoteStyle>(d);
  const c = pin ? { x: at.x, y: at.y - 13 } : at;
  const out: Shape[] = [
    { k: 'glyph', x: c.x, y: c.y, size: pin ? 28 : 24, box: 24, paths: [pin ? PIN : NOTE], fill: s.symbolColor, stroke: { color: contrastText(s.symbolColor), width: 1.4 } },
  ];
  if (pin) out.push(poly([-2.6, 0, 2.6, 0].map((v, i) => ({ x: c.x + v, y: c.y - 2.4 + [0, -2.6, 0, 2.6][i] })), { closed: true, fill: contrastText(s.symbolColor), hit: false }));
  if (!ctx.active || !d.text) return out;
  // Opens to the side with more room.
  const above = c.y > ctx.h / 2;
  const x = Math.max(8, Math.min(ctx.w - 8, c.x));
  const h = x < 140 ? 'left' : x > ctx.w - 140 ? 'right' : 'center';
  out.push(
    box(d, { x: h === 'left' ? x - 12 : h === 'right' ? x + 12 : x, y: c.y + (above ? -20 : 20) }, { ...s, bg: true, wrap: true }, ctx, {
      h,
      v: above ? 'bottom' : 'top',
      align: 'left',
      bg: s.bgColor || ctx.bgColor,
      border: s.borderColor,
    }),
  );
  return out;
};

const noteDefaults = boxDefaults({ symbolColor: BLUE, bgColor: '', border: true, wrapWidth: 220 });
const noteProps: OptionSpec[] = [
  { key: 'symbolColor', label: 'dr.symbol', kind: 'color' },
  ...fontProps,
  { key: 'bgColor', label: 'dr.fill', kind: 'color', opacity: true, allowEmpty: true },
  { key: 'borderColor', label: 'dr.border', kind: 'color', opacity: true, inline: true },
  { key: 'wrapWidth', label: 'dr.wrapWidth', kind: 'int', min: 80, max: 600, unit: 'px' },
];

defineTools(
  base('text', { geometry: (d, ctx) => [box(d, toPt(ctx, d.points[0]), styleOf<BoxStyle>(d), ctx)] }, boxDefaults(), textProps),
  base(
    'anchoredtext',
    { screen: true, reach: undefined, geometry: (d, ctx) => [box(d, onScreen(d, ctx), styleOf<BoxStyle>(d), ctx)] },
    boxDefaults(),
    textProps,
  ),
  base('note', { geometry: (d, ctx) => noteShapes(d, toPt(ctx, d.points[0]), ctx, false) }, noteDefaults, noteProps),
  base('anchorednote', { screen: true, reach: undefined, geometry: (d, ctx) => noteShapes(d, onScreen(d, ctx), ctx, false) }, noteDefaults, noteProps),
  base('pin', { geometry: (d, ctx) => noteShapes(d, toPt(ctx, d.points[0]), ctx, true) }, noteDefaults, noteProps),
);

// --- Boxes that point at something ---------------------------------------------------------

/** The box as an outline with a tail to `to`; a plain box when the tip is inside it. */
function speech(b: { x: number; y: number; w: number; h: number }, to: Pt, tail = 9): Pt[] {
  const [x0, y0, x1, y1] = [b.x, b.y, b.x + b.w, b.y + b.h];
  const c = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
  const corners = [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  if (to.x >= x0 && to.x <= x1 && to.y >= y0 && to.y <= y1) return corners;
  const dx = Math.abs(to.x - c.x) / b.w;
  const dy = Math.abs(to.y - c.y) / b.h;
  const side = dy >= dx ? (to.y < c.y ? 0 : 2) : to.x > c.x ? 1 : 3;
  const [p, q] = [corners[side], corners[(side + 1) % 4]];
  const len = dist(p, q);
  const want = side % 2 === 0 ? Math.abs(to.x - p.x) * Math.sign((to.x - p.x) * (q.x - p.x)) : Math.abs(to.y - p.y) * Math.sign((to.y - p.y) * (q.y - p.y));
  const half = Math.min(tail, len / 4);
  const k = Math.max(half + 3, Math.min(len - half - 3, want));
  const on = (d: number): Pt => ({ x: p.x + ((q.x - p.x) * d) / len, y: p.y + ((q.y - p.y) * d) / len });
  return [...corners.slice(0, side + 1), on(k - half), to, on(k + half), ...corners.slice(side + 1)];
}

interface CalloutStyle extends BoxStyle {
  color: string;
  width: number;
}

const tailed = (d: Drawing, tip: Pt, label: TextShape, s: CalloutStyle, ctx: GeoCtx, fill: string): Shape[] => [
  poly(speech(layoutText(label, ctx.measure), tip), { closed: true, fill, stroke: { color: s.color, width: s.width } }),
  label,
];

const calloutProps: OptionSpec[] = [
  ...fontProps,
  { key: 'bgColor', label: 'dr.fill', kind: 'color', opacity: true },
  { key: 'color', label: 'dr.border', kind: 'color', opacity: true, inline: true },
  ...wrapProps,
];

const priceProps: OptionSpec[] = [
  ...fontProps,
  { key: 'bgColor', label: 'dr.fill', kind: 'color', opacity: true },
  { key: 'color', label: 'dr.border', kind: 'color', opacity: true, inline: true },
];

defineTools(
  base(
    'callout',
    {
      points: 2,
      geometry: (d, ctx) => {
        const s = styleOf<CalloutStyle>(d);
        const [tip, at] = d.points.map((p) => toPt(ctx, p));
        if (!at) return [];
        return tailed(d, tip, box(d, at, { ...s, bg: false, border: false }, ctx, { h: 'center', v: 'middle', align: 'left', pad: 9 }), s, ctx, s.bgColor);
      },
    },
    boxDefaults({ textColor: '#ffffff', bgColor: 'rgba(0, 151, 167, 0.8)', color: '#0097a7', width: 1, wrap: true }),
    calloutProps,
  ),
  base(
    'comment',
    {
      geometry: (d, ctx) => {
        const s = styleOf<CalloutStyle>(d);
        const tip = toPt(ctx, d.points[0]);
        return tailed(d, tip, box(d, { x: tip.x - 14, y: tip.y - 12 }, { ...s, bg: false, border: false }, ctx, { h: 'left', v: 'bottom', align: 'left', pad: 9 }), s, ctx, s.bgColor);
      },
    },
    boxDefaults({ textColor: '#ffffff', bgColor: BLUE, color: BLUE, width: 1, wrap: true }),
    calloutProps,
  ),
  base(
    'pricelabel',
    {
      text: undefined,
      geometry: (d, ctx) => {
        const s = styleOf<CalloutStyle>(d);
        const tip = toPt(ctx, d.points[0]);
        const label = text(tip.x + 12, tip.y - 14, ctx.price(d.points[0].p), s.fontSize, s.textColor || '#ffffff', { v: 'bottom', pad: 6, bold: s.bold, italic: s.italic });
        return tailed(d, tip, label, s, ctx, s.bgColor);
      },
    },
    boxDefaults({ textColor: '#ffffff', bgColor: BLUE, color: BLUE, width: 1 }),
    priceProps,
  ),
  base(
    'pricenote',
    {
      points: 2,
      text: 'label',
      geometry: (d, ctx) => {
        const s = styleOf<CalloutStyle>(d);
        const [a, b] = d.points.map((p) => toPt(ctx, p));
        if (!b) return [];
        const value = ctx.price(d.points[0].p);
        const label = text(b.x, b.y, d.text ? `${value}\n${d.text}` : value, s.fontSize, s.textColor || '#ffffff', {
          h: b.x >= a.x ? 'left' : 'right',
          v: 'middle',
          align: 'left',
          pad: 6,
          radius: 3,
          bg: s.bgColor,
          bold: s.bold,
          italic: s.italic,
          part: 'text',
        });
        return [line(a, b, { color: s.color, width: 1 }), poly(dot(a, 3), { closed: true, fill: s.color }), label];
      },
    },
    boxDefaults({ textColor: '#ffffff', bgColor: BLUE, color: BLUE, width: 1 }),
    priceProps,
  ),
  base(
    'signpost',
    {
      geometry: (d, ctx) => {
        const s = styleOf<CalloutStyle>(d);
        const at = toPt(ctx, d.points[0]);
        const bar = ctx.bars[ctx.index(d.points[0].t)];
        const [top, low] = bar ? [ctx.y(bar.high), ctx.y(bar.low)] : [at.y + 40, at.y + 40];
        const above = at.y <= (top + low) / 2;
        const foot = above ? top - 4 : low + 4;
        const label = box(d, at, { ...s, bg: true, border: false }, ctx, {
          text: `${s.emoji ? `${s.emoji} ` : ''}${d.text || (ctx.active ? '…' : '')}`.trim(),
          h: 'center',
          v: 'middle',
          pad: 6,
          radius: 4,
          color: s.textColor || contrastText(s.bgColor),
        });
        return [
          line({ x: at.x, y: foot }, { x: at.x, y: at.y }, { color: s.bgColor, width: 1, dash: 'dashed' }),
          poly(dot({ x: at.x, y: foot }, 2.5), { closed: true, fill: s.bgColor, hit: false }),
          label,
        ];
      },
    },
    boxDefaults({ bgColor: GREEN, emoji: '', wrap: true }),
    [...fontProps, { key: 'bgColor', label: 'dr.fill', kind: 'color', opacity: true }, { key: 'emoji', label: 'dr.emoji', kind: 'text', maxLength: 8 }, ...wrapProps],
  ),
  base(
    'flag',
    {
      text: undefined,
      reach: () => 40,
      geometry: (d, ctx) => {
        const { color } = styleOf(d);
        const { x, y } = toPt(ctx, d.points[0]);
        return [
          line({ x, y }, { x, y: y - 26 }, { color: ctx.theme === 'dark' ? '#b2b5be' : '#5d606b', width: 2 }),
          poly([{ x: x + 1, y: y - 26 }, { x: x + 19, y: y - 24 }, { x: x + 14, y: y - 18.5 }, { x: x + 19, y: y - 13 }, { x: x + 1, y: y - 13 }], { closed: true, fill: color }),
        ];
      },
      menu: undefined,
    },
    { color: BLUE },
    [{ key: 'color', label: 'dr.color', kind: 'color', opacity: true }],
  ),
);

export function dot(c: Pt, r: number): Pt[] {
  return Array.from({ length: 12 }, (_, i) => ({ x: c.x + r * Math.cos((i * Math.PI) / 6), y: c.y + r * Math.sin((i * Math.PI) / 6) }));
}

/** Where a line leaves the pane, for labels that must stay in view. */
export const visiblePart = (a: Pt, b: Pt, ctx: GeoCtx): [Pt, Pt] | null => clipLine(a, b, false, false, ctx.w, ctx.h, 0);
