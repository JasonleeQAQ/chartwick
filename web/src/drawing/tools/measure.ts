import type { OptionSpec, Values } from '../../ui/options';
import { withAlpha } from '../../ui/color';
import { square } from '../constrain';
import { toPt, type GeoCtx } from '../context';
import type { Pt } from '../geometry';
import type { Drawing } from '../model';
import { defineTools, strokeOf, styleOf, type Style, type ToolDef } from '../registry';
import { inPane, line, rect, text, type Shape } from '../shapes';
import { priceLine, spanOf, timeLine, volumeLine } from '../stats';
import { BLUE, fillDefaults, fillProps, fontProps, lineDefaults, lineProps, RED, textDefaults } from '../style';
import { boxHandles, moveBoxHandle } from './shapes';

interface RangeStyle extends Style {
  border: boolean;
  borderColor: string;
  labelBg: string;
  showVolume: boolean;
}

type Kind = 'date' | 'price' | 'both' | 'measure';

export const rangeStats = (d: Drawing, ctx: GeoCtx, kind: Kind, volume = true): string[] => {
  const [A, B] = d.points;
  if (!B) return [];
  const span = spanOf(A, B, ctx);
  const rows: string[] = [];
  if (kind !== 'date') rows.push(priceLine(span, ctx));
  if (kind !== 'price') {
    rows.push(timeLine(span));
    if (volume && span.volume > 0) rows.push(volumeLine(span));
  }
  return rows;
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
  const out: Shape[] = [rect(a, b, { fill: s.fill ? fill : undefined, stroke: s.border ? { color: s.borderColor || color, width: 1 } : undefined })];
  if (kind === 'price') out.push(line({ x: a.x, y: a.y }, { x: b.x, y: a.y }, stroke), line({ x: a.x, y: b.y }, { x: b.x, y: b.y }, stroke));
  if (kind === 'date') out.push(line({ x: a.x, y: a.y }, { x: a.x, y: b.y }, stroke), line({ x: b.x, y: a.y }, { x: b.x, y: b.y }, stroke));
  if (kind !== 'date' && Math.abs(b.y - a.y) > 4) out.push(line({ x: m.x, y: a.y }, { x: m.x, y: b.y }, stroke, { capB: 'arrow' }));
  if (kind !== 'price' && Math.abs(b.x - a.x) > 4) out.push(line({ x: a.x, y: m.y }, { x: b.x, y: m.y }, stroke, { capB: 'arrow' }));
  const rows = rangeStats(d, ctx, kind, s.showVolume !== false);
  if (d.text) rows.push(d.text);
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

const range = (id: string, kind: Kind, more: Partial<ToolDef> = {}, over: Values = {}): ToolDef => {
  const props: OptionSpec[] = [
    ...lineProps,
    ...fillProps,
    { key: 'border', label: 'dr.border', kind: 'bool' },
    { key: 'borderColor', label: 'dr.color', kind: 'color', opacity: true, inline: true },
    { key: 'labelBg', label: 'dr.labelBg', kind: 'color', opacity: true, allowEmpty: true },
    ...(kind === 'price' ? [] : [{ key: 'showVolume', label: 'dr.showVolume', kind: 'bool' } satisfies OptionSpec]),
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
      labelBg: '',
      showVolume: true,
      ...textDefaults({ fontSize: 12 }),
      ...over,
    },
    props,
    reach: () => 260,
    constrain: square,
    geometry: (d, ctx) => rangeShapes(d, ctx, kind),
    handles: boxHandles,
    moveHandle: moveBoxHandle,
    stats: (d, ctx) => rangeStats(d, ctx, kind),
    ...more,
  };
};

defineTools(range('pricerange', 'price'), range('daterange', 'date'), range('datepricerange', 'both'), range('measure', 'measure', { text: undefined }));
