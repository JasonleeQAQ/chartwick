import type { OptionSpec, Values } from '../../ui/options';
import { angle45 } from '../constrain';
import { toPt, type GeoCtx } from '../context';
import { ellipsePts, mid, type Pt } from '../geometry';
import type { Drawing } from '../model';
import { defineTools, strokeOf, styleOf, type Style, type ToolDef } from '../registry';
import { inPane, line, lineText, poly, text, type Cap, type Shape, type TextShape } from '../shapes';
import { barsText, duration, percent, priceLine, spanOf, timeLine } from '../stats';
import { alignProps, BLUE, capDefaults, capProps, extendDefaults, extendProps, fontProps, lineDefaults, lineProps, textDefaults } from '../style';

export interface TrendStyle extends Style {
  capA: Cap;
  capB: Cap;
  middle: boolean;
  priceLabels: boolean;
  statPrice: boolean;
  statPercent: boolean;
  statTicks: boolean;
  statBars: boolean;
  statTime: boolean;
  statAngle: boolean;
  statDistance: boolean;
  statPos: 'left' | 'center' | 'right';
  statAlways: boolean;
}

const STATS = ['statPrice', 'statPercent', 'statTicks', 'statBars', 'statTime', 'statDistance', 'statAngle'] as const;
const statDefaults = (on: boolean): Values => ({
  ...Object.fromEntries(STATS.map((k) => [k, on])),
  statPos: 'right',
  statAlways: on,
});
const statProps: OptionSpec[] = [
  ...STATS.map((k): OptionSpec => ({ key: k, label: `dr.${k}`, kind: 'bool', group: 'dr.stats' })),
  {
    key: 'statPos',
    label: 'dr.statPos',
    kind: 'select',
    choices: ['left', 'center', 'right'].map((v) => ({ value: v, label: `dr.align.${v}` })),
  },
  { key: 'statAlways', label: 'dr.statAlways', kind: 'bool' },
];

/** Angle as seen on screen, counter-clockwise from the right. */
export const angleDeg = (a: Pt, b: Pt): number => (Math.atan2(a.y - b.y, b.x - a.x) * 180) / Math.PI;

export function trendStats(d: Drawing, ctx: GeoCtx, s = styleOf<TrendStyle>(d)): string[] {
  const [A, B] = d.points;
  if (!B) return [];
  const [a, b] = [toPt(ctx, A), toPt(ctx, B)];
  const span = spanOf(A, B, ctx);
  const rows: string[] = [];
  const sign = span.dp < 0 ? '−' : '';
  const price = [
    s.statPrice && `${sign}${ctx.price(Math.abs(span.dp))}`,
    s.statPercent && (s.statPrice ? `(${percent(span.pct)})` : percent(span.pct)),
    s.statTicks && String(span.ticks).replace('-', '−'),
  ].filter(Boolean);
  if (price.length > 0) rows.push(price.join(' '));
  const time = [
    s.statBars && barsText(span.bars),
    s.statTime && duration(span.sec),
    s.statDistance && `${Math.round(Math.hypot(b.x - a.x, b.y - a.y))} px`,
  ].filter(Boolean);
  if (time.length > 0) rows.push(time.join(', '));
  if (s.statAngle) rows.push(`${angleDeg(a, b).toFixed(1).replace('-', '−')}°`);
  return rows;
}

export function statsBox(rows: string[], at: Pt, ctx: GeoCtx, h: 'left' | 'center' | 'right', v: 'top' | 'middle' | 'bottom'): TextShape {
  const dark = ctx.theme === 'dark';
  return text(at.x, at.y, rows.join('\n'), 12, dark ? '#d1d4dc' : '#131722', {
    h,
    v,
    align: 'left',
    bg: dark ? '#1e222d' : '#ffffff',
    border: dark ? '#434651' : '#d1d4dc',
    pad: 7,
    radius: 4,
    part: 'stats',
  });
}

export function trendGeometry(d: Drawing, ctx: GeoCtx): Shape[] {
  const s = styleOf<TrendStyle>(d);
  const [a, b] = d.points.map((p) => toPt(ctx, p));
  if (!b) return [];
  const stroke = strokeOf(s);
  const out: Shape[] = [line(a, b, stroke, { extA: s.extendL, extB: s.extendR, capA: s.capA, capB: s.capB, part: 'line' })];
  if (s.middle) {
    const m = mid(a, b);
    out.push(poly(ellipsePts(m, 3 + s.width / 2, 3 + s.width / 2), { closed: true, fill: s.color, hit: false }));
  }
  if (s.priceLabels) {
    d.points.forEach((p, i) => {
      const at = i === 0 ? a : b;
      const left = i === 0 ? a.x <= b.x : b.x < a.x;
      out.push(text(at.x + (left ? -6 : 6), at.y, ctx.price(p.p), 12, s.color, { h: left ? 'right' : 'left', v: 'middle' }));
    });
  }
  if (d.text) out.push(lineText(a, b, d.text, { size: s.fontSize, color: s.textColor || s.color, bold: s.bold, italic: s.italic, h: s.alignH, v: s.alignV }));
  if (s.statAlways || ctx.active) {
    const rows = trendStats(d, ctx, s);
    if (rows.length > 0) {
      const [l, r] = a.x <= b.x ? [a, b] : [b, a];
      const at = s.statPos === 'left' ? l : s.statPos === 'right' ? r : mid(a, b);
      // On the side of the line that is free: below a rising end, above a falling one.
      const v = r.y <= l.y === (s.statPos === 'left') ? 'bottom' : 'top';
      const off = v === 'top' ? 10 : -10;
      out.push(inPane(statsBox(rows, { x: at.x + (s.statPos === 'left' ? -10 : 10), y: at.y + off }, ctx, s.statPos === 'left' ? 'right' : 'left', v), a.x, b.x, ctx));
    }
  }
  return out;
}

const segmentReach = (d: Drawing): number | null => {
  const s = styleOf<TrendStyle>(d);
  return s.extendL || s.extendR ? null : d.text || s.statAlways ? 400 : 90;
};

const trendProps: OptionSpec[] = [
  ...lineProps,
  ...extendProps,
  ...capProps,
  { key: 'middle', label: 'dr.middle', kind: 'bool' },
  { key: 'priceLabels', label: 'dr.priceLabels', kind: 'bool' },
  ...statProps,
  ...fontProps,
  ...alignProps,
];

const trend = (id: string, over: Values, more: Partial<ToolDef> = {}): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'lines',
  section: 'dr.section.lines',
  points: 2,
  text: 'label',
  defaults: {
    ...lineDefaults(),
    ...extendDefaults,
    ...capDefaults,
    middle: false,
    priceLabels: false,
    ...statDefaults(false),
    ...textDefaults({ alignV: 'top' }),
    ...over,
  },
  props: trendProps,
  reach: segmentReach,
  constrain: angle45,
  geometry: trendGeometry,
  stats: (d, ctx) => {
    if (d.points.length < 2) return [];
    const span = spanOf(d.points[0], d.points[1], ctx);
    return [priceLine(span, ctx), timeLine(span)];
  },
  ...more,
});

defineTools(
  trend('trendline', {}, { keys: ['Alt+T'] }),
  trend('ray', { extendR: true }),
  trend('infoline', statDefaults(true)),
  trend('extended', { extendL: true, extendR: true }),
  trend('angle', {}, {
    geometry: (d, ctx) => {
      const out = trendGeometry(d, ctx);
      const [a, b] = d.points.map((p) => toPt(ctx, p));
      if (!b) return out;
      const s = styleOf<TrendStyle>(d);
      const deg = angleDeg(a, b);
      const r = 50;
      const thin = { color: s.color, width: 1, dash: 'dotted' as const };
      out.push(
        line(a, { x: a.x + r + 14, y: a.y }, thin, { hit: false }),
        poly(ellipsePts(a, r, r, 0, 0, (-deg * Math.PI) / 180), { stroke: thin, hit: false }),
        text(a.x + r + 18, a.y, `${deg.toFixed(1).replace('-', '−')}°`, 12, s.color, { v: 'middle' }),
      );
      return out;
    },
  }),
);

// --- Level and upright lines ---------------------------------------------------

interface AxisStyle extends Style {
  showPrice: boolean;
  showTime: boolean;
  textDir?: 'along' | 'level';
}

const label = (d: Drawing, s: Style, at: Pt, h: 'left' | 'center' | 'right', v: 'top' | 'middle' | 'bottom', angle = 0): Shape[] =>
  d.text
    ? [text(at.x, at.y, d.text, s.fontSize, s.textColor || s.color, { h, v, angle, bold: s.bold, italic: s.italic, pad: 4, part: 'text' })]
    : [];

/** The box edge that touches the line is the opposite of where the text sits. */
const facing = { top: 'bottom', middle: 'middle', bottom: 'top' } as const;

function levelLine(d: Drawing, ctx: GeoCtx, ray: boolean): Shape[] {
  const s = styleOf<AxisStyle>(d);
  const a = toPt(ctx, d.points[0]);
  const x0 = ray ? a.x : 0;
  const out: Shape[] = [line({ x: x0, y: a.y }, { x: Math.max(x0 + 1, ctx.w), y: a.y }, strokeOf(s), { extA: !ray, extB: true, part: 'line' })];
  const from = Math.max(x0, 0);
  const x = s.alignH === 'left' ? from + 4 : s.alignH === 'right' ? ctx.w - 4 : (from + ctx.w) / 2;
  if (from < ctx.w) out.push(...label(d, s, { x, y: a.y }, s.alignH, facing[s.alignV]));
  return out;
}

function uprightLine(d: Drawing, ctx: GeoCtx): Shape[] {
  const s = styleOf<AxisStyle>(d);
  const { x } = toPt(ctx, d.points[0]);
  const y = s.alignV === 'top' ? 6 : s.alignV === 'bottom' ? ctx.h - 6 : ctx.h / 2;
  const h = s.alignV === 'top' ? 'right' : s.alignV === 'bottom' ? 'left' : 'center';
  const main = line({ x, y: 0 }, { x, y: ctx.h }, strokeOf(s), { extA: true, extB: true, part: 'line' });
  if (s.textDir === 'level') return [main, ...label(d, s, { x: x + (s.alignH === 'left' ? -4 : s.alignH === 'right' ? 4 : 0), y }, s.alignH === 'left' ? 'right' : s.alignH === 'right' ? 'left' : 'center', s.alignV)];
  return [
    main,
    ...label(d, s, { x: x + (s.alignH === 'left' ? -2 : s.alignH === 'right' ? 2 : 0), y }, h, s.alignH === 'left' ? 'bottom' : s.alignH === 'right' ? 'top' : 'middle', -Math.PI / 2),
  ];
}

const axis = (id: string, more: Partial<ToolDef> & Pick<ToolDef, 'geometry'>, extra: OptionSpec[], over: Values): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'lines',
  section: 'dr.section.lines',
  points: 1,
  text: 'label',
  defaults: { ...lineDefaults(BLUE, 1), ...textDefaults(over), showPrice: true, showTime: true },
  props: [...lineProps, ...extra, ...fontProps, ...alignProps],
  ...more,
});
const showPrice: OptionSpec = { key: 'showPrice', label: 'dr.showPrice', kind: 'bool' };
const showTime: OptionSpec = { key: 'showTime', label: 'dr.showTime', kind: 'bool' };
const prices: ToolDef['axisPrices'] = (d) => {
  const s = styleOf<AxisStyle>(d);
  return s.showPrice ? [{ price: d.points[0].p, color: s.color }] : [];
};
const times: ToolDef['axisTimes'] = (d) => {
  const s = styleOf<AxisStyle>(d);
  return s.showTime ? [{ time: d.points[0].t, color: s.color }] : [];
};

/** The grip of an endless level line stays in view wherever its anchor is. */
const gripOnLine: ToolDef['handles'] = (d, ctx) => {
  const a = toPt(ctx, d.points[0]);
  return [{ id: 'p0', x: a.x < 0 || a.x > ctx.w ? ctx.w / 2 : a.x, y: a.y, cursor: 'ns-resize' }];
};

defineTools(
  axis('hline', { keys: ['Alt+H'], geometry: (d, ctx) => levelLine(d, ctx, false), axisPrices: prices, handles: gripOnLine }, [showPrice], { alignV: 'top', alignH: 'right' }),
  axis('hray', { keys: ['Alt+J'], geometry: (d, ctx) => levelLine(d, ctx, true), axisPrices: prices }, [showPrice], { alignV: 'top', alignH: 'center' }),
  axis(
    'vline',
    {
      keys: ['Alt+V'],
      geometry: uprightLine,
      axisTimes: times,
      allPanes: true,
      handles: (d, ctx) => {
        const a = toPt(ctx, d.points[0]);
        return [{ id: 'p0', x: a.x, y: a.y < 0 || a.y > ctx.h || !Number.isFinite(a.y) ? ctx.h / 2 : a.y, cursor: 'ew-resize' }];
      },
    },
    [showTime, { key: 'textDir', label: 'dr.textDir', kind: 'select', choices: ['along', 'level'].map((v) => ({ value: v, label: `dr.textDir.${v}` })) }],
    { alignV: 'top', alignH: 'right', textDir: 'along' },
  ),
  axis(
    'cross',
    {
      keys: ['Alt+C'],
      text: undefined,
      props: [...lineProps, showPrice, showTime],
      geometry: (d, ctx) => {
        const { x, y } = toPt(ctx, d.points[0]);
        const stroke = strokeOf(styleOf(d));
        return [
          line({ x: 0, y }, { x: ctx.w, y }, stroke, { extA: true, extB: true }),
          line({ x, y: 0 }, { x, y: ctx.h }, stroke, { extA: true, extB: true }),
        ];
      },
      axisPrices: prices,
      axisTimes: times,
    },
    [],
    {},
  ),
);

export const arrowLine = (): ToolDef => trend('arrow', { capB: 'arrow' }, { group: 'shapes', section: 'dr.section.arrows' });
