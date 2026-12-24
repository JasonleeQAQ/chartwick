import type { OptionSpec, Values } from '../../ui/options';
import { withAlpha } from '../../ui/color';
import { square } from '../constrain';
import { lacking, toPt, type GeoCtx } from '../context';
import type { Pt } from '../geometry';
import type { Drawing } from '../model';
import { defineTools, strokeOf, styleOf, type Style, type ToolDef } from '../registry';
import { inPane, line, rect, text, type Shape } from '../shapes';
import { barsText, duration, percent, priceText, spanOf, tickText, volumeLine } from '../stats';
import { BLUE, extendDefaults, extendProps, fillDefaults, fillProps, fontProps, lineDefaults, lineProps, RED, textDefaults } from '../style';
import { boxHandles, moveBoxHandle } from './shapes';

interface RangeStyle extends Style {
  border: boolean;
  borderColor: string;
  borderWidth: number;
  borderDash: Style['dash'];
  labelBg: string;
  extendT: boolean;
  extendB: boolean;
  statPrice: boolean;
  statPercent: boolean;
  statTicks: boolean;
  statBars: boolean;
  statTime: boolean;
  showVolume: boolean;
}

type Kind = 'date' | 'price' | 'both' | 'measure';

/** The figures of a range; of those the style can leave out, only what it wants. */
export const rangeStats = (d: Drawing, ctx: GeoCtx, kind: Kind, s?: RangeStyle): string[] => {
  const [A, B] = d.points;
  if (!B) return [];
  const span = spanOf(A, B, ctx);
  const rows: string[] = [];
  const row = (sep: string, ...parts: Array<string | false>): void => void rows.push(parts.filter(Boolean).join(sep));
  const wants = (key: 'statPrice' | 'statPercent' | 'statTicks' | 'statBars' | 'statTime' | 'showVolume'): boolean => s?.[key] !== false;
  const price = wants('statPrice') && priceText(span, ctx);
  const share = wants('statPercent') && percent(span.pct);
  if (kind !== 'date') row(' ', price, share && (price ? `(${share})` : share), wants('statTicks') && tickText(span));
  if (kind !== 'price') {
    row(', ', wants('statBars') && barsText(span.bars), wants('statTime') && duration(span.sec));
    if (wants('showVolume') && span.volume > 0 && !lacking(ctx, Math.min(d.points[0].t, d.points[1].t))) rows.push(volumeLine(span));
  }
  return rows.filter(Boolean);
};

function rangeShapes(d: Drawing, ctx: GeoCtx, kind: Kind): Shape[] {
  const s = styleOf<RangeStyle>(d);
  const [a, b] = d.points.map((p) => toPt(ctx, p));
  if (!b) return [];
  const down = d.points[1].p < d.points[0].p;
  // The quick ruler tells rise and fall by its colour; the others keep the chosen one.
  const color = kind === 'measure' && down ? RED : s.color;
  const fill = kind === 'measure' ? withAlpha(color, 0.18) : s.fillColor;
  const stroke = { ...strokeOf(s), color };
  const m: Pt = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  // A range of prices goes on to the sides, one of dates up and down.
  const [l, r] = [Math.min(a.x, b.x, s.extendL ? -60 : Infinity), Math.max(a.x, b.x, s.extendR ? ctx.w + 60 : -Infinity)];
  const [t, u] = [Math.min(a.y, b.y, s.extendT ? -60 : Infinity), Math.max(a.y, b.y, s.extendB ? ctx.h + 60 : -Infinity)];
  const out: Shape[] = [rect({ x: l, y: t }, { x: r, y: u }, { fill: s.fill ? fill : undefined, stroke: s.border ? { color: s.borderColor || color, width: s.borderWidth, dash: s.borderDash } : undefined })];
  if (kind === 'price') out.push(line({ x: l, y: a.y }, { x: r, y: a.y }, stroke), line({ x: l, y: b.y }, { x: r, y: b.y }, stroke));
  if (kind === 'date') out.push(line({ x: a.x, y: t }, { x: a.x, y: u }, stroke), line({ x: b.x, y: t }, { x: b.x, y: u }, stroke));
  if (kind !== 'date' && Math.abs(b.y - a.y) > 4) out.push(line({ x: m.x, y: a.y }, { x: m.x, y: b.y }, stroke, { capB: 'arrow' }));
  if (kind !== 'price' && Math.abs(b.x - a.x) > 4) out.push(line({ x: a.x, y: m.y }, { x: b.x, y: m.y }, stroke, { capB: 'arrow' }));
  const rows = rangeStats(d, ctx, kind, s);
  if (d.text) rows.push(d.text);
  if (rows.length === 0) return out;
  const under = kind === 'date' ? true : down;
  const [top, bottom] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
  const y = under ? bottom + 10 : top - 10;
  const height = rows.length * s.fontSize * 1.3 + 16;
  // Turned inwards when the label would leave the pane.
  const seen = top < ctx.h && bottom > 0;
  const flip = seen && (under ? y + height > ctx.h && bottom - height > 0 : y - height < 0 && top + height < ctx.h);
  out.push(
    inPane(text(m.x, flip ? (under ? ctx.h - 4 : 4) : y, rows.join('\n'), s.fontSize, s.textColor || (ctx.theme === 'dark' ? '#d1d4dc' : '#131722'), {
      h: 'center',
      v: under !== flip ? 'top' : 'bottom',
      align: 'center',
      bg: kind === 'measure' ? color : s.labelBg || (ctx.theme === 'dark' ? '#1e222d' : '#ffffff'),
      border: kind === 'measure' ? undefined : ctx.theme === 'dark' ? '#434651' : '#d1d4dc',
      ...(kind === 'measure' ? { color: '#ffffff' } : {}),
      pad: 8,
      radius: 4,
      bold: s.bold,
      italic: s.italic,
      part: 'stats',
    }), a.x, b.x, ctx),
  );
  return out;
}

const upDown: OptionSpec[] = [
  { key: 'extendT', label: 'dr.extendT', kind: 'bool' },
  { key: 'extendB', label: 'dr.extendB', kind: 'bool' },
];

const range = (id: string, kind: Kind, more: Partial<ToolDef> = {}, over: Values = {}): ToolDef => {
  const stats = [...(kind === 'date' ? [] : ['statPrice', 'statPercent', 'statTicks']), ...(kind === 'price' ? [] : ['statBars', 'statTime', 'showVolume'])];
  const props: OptionSpec[] = [
    ...lineProps,
    ...fillProps,
    { key: 'border', label: 'dr.border', kind: 'bool' },
    { key: 'borderColor', label: 'dr.color', kind: 'color', opacity: true, inline: true },
    { key: 'borderWidth', label: 'dr.width', kind: 'lineWidth', inline: true },
    { key: 'borderDash', label: 'dr.dash', kind: 'lineStyle', inline: true },
    ...(kind === 'price' ? extendProps : kind === 'date' ? upDown : []),
    { key: 'labelBg', label: 'dr.labelBg', kind: 'color', opacity: true, allowEmpty: true },
    ...stats.map((key): OptionSpec => ({ key, label: `dr.${key}`, kind: 'bool', group: 'dr.stats' })),
    ...fontProps,
  ];
  return {
    id,
    title: `tool.${id}`,
    icon: `draw-${id}`,
    group: 'forecast',
    section: 'dr.section.measure',
    points: 2,
    text: 'label',
    defaults: {
      ...lineDefaults(BLUE, 1),
      ...fillDefaults(withAlpha(BLUE, 0.15)),
      border: false,
      borderColor: '#667b8b',
      borderWidth: 1,
      borderDash: 'solid',
      labelBg: '',
      ...(kind === 'price' ? extendDefaults : kind === 'date' ? { extendT: false, extendB: false } : {}),
      ...Object.fromEntries(stats.map((key) => [key, true])),
      ...textDefaults({ fontSize: 12 }),
      ...over,
    },
    props,
    reach: (d) => (['extendL', 'extendR', 'extendT', 'extendB'] as const).some((k) => styleOf<RangeStyle>(d)[k]) ? null : 260,
    constrain: square,
    geometry: (d, ctx) => rangeShapes(d, ctx, kind),
    handles: boxHandles,
    moveHandle: moveBoxHandle,
    stats: (d, ctx) => rangeStats(d, ctx, kind),
    ...more,
  };
};

defineTools(range('pricerange', 'price'), range('daterange', 'date'), range('datepricerange', 'both'), range('measure', 'measure', { text: undefined }));
