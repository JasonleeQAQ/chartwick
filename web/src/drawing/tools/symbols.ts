import { contrastText } from '../../ui/contrast';
import type { OptionSpec } from '../../ui/options';
import { toPt, type GeoCtx } from '../context';
import { ellipsePts, rotate, type Pt } from '../geometry';
import type { Drawing } from '../model';
import { defineTools, styleOf, type Handle, type Style, type ToolDef } from '../registry';
import { poly, text, type Shape } from '../shapes';
import { BLUE, ORANGE } from '../style';
import { iconPaths } from '../symbols';

interface SymbolStyle extends Style {
  glyph: string;
  emoji: string;
  size: number;
  angle: number;
}

const MIN = 12;
const MAX = 400;
const rad = (deg: number): number => (deg * Math.PI) / 180;
const place = (d: Drawing, ctx: GeoCtx): { s: SymbolStyle; c: Pt } => ({ s: styleOf<SymbolStyle>(d), c: toPt(ctx, d.points[0]) });

/** The middle moves it, the corner makes it larger and turns it. */
const handles = (d: Drawing, ctx: GeoCtx): Handle[] => {
  const { s, c } = place(d, ctx);
  return [{ id: 'p0', ...c }, { id: 'size', ...rotate({ x: c.x + s.size / 2, y: c.y + s.size / 2 }, c, rad(s.angle)), cursor: 'nwse-resize' }];
};

const moveHandle: NonNullable<ToolDef['moveHandle']> = (d, handle, to, ctx, shift) => {
  if (handle === 'p0') return { points: [{ t: ctx.t(to.x), p: ctx.p(to.y) }] };
  const { c } = place(d, ctx);
  const size = Math.max(MIN, Math.min(MAX, Math.round(Math.hypot(to.x - c.x, to.y - c.y) * Math.SQRT2)));
  const turned = Math.round((Math.atan2(to.y - c.y, to.x - c.x) * 180) / Math.PI - 45);
  // Near upright it stays upright; Shift turns in steps of 15°.
  const angle = shift ? Math.round(turned / 15) * 15 : Math.abs(turned) < 6 ? 0 : turned;
  return { style: { ...d.style, size, angle } };
};

const sizeProps: OptionSpec[] = [
  { key: 'size', label: 'dr.size', kind: 'int', min: MIN, max: MAX, unit: 'px' },
  { key: 'angle', label: 'dr.rotation', kind: 'int', min: -180, max: 360, unit: '°' },
];

const symbol = (id: string, more: Pick<ToolDef, 'defaults' | 'props'>, draw: (s: SymbolStyle, c: Pt) => Shape[]): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'icons',
  section: 'dr.section.icons',
  points: 1,
  reach: () => MAX,
  handles,
  moveHandle,
  ...more,
  geometry: (d, ctx) => {
    const { s, c } = place(d, ctx);
    return draw(s, c);
  },
});

const glyph = (s: SymbolStyle, c: Pt, size: number, color: string): Shape => ({ k: 'glyph', ...c, size, box: 24, paths: iconPaths(s.glyph), stroke: { color, width: 2 }, angle: rad(s.angle), part: 'symbol' });

defineTools(
  symbol('icon', { defaults: { glyph: 'heart', color: BLUE, size: 40, angle: 0 }, props: [{ key: 'color', label: 'dr.color', kind: 'color', opacity: true }, ...sizeProps] }, (s, c) => [glyph(s, c, s.size, s.color)]),
  symbol('emoji', { defaults: { emoji: '🚀', size: 40, angle: 0 }, props: sizeProps }, (s, c) => [text(c.x, c.y, s.emoji, s.size * 0.85, '#000000', { h: 'center', v: 'middle', angle: rad(s.angle), part: 'symbol' })]),
  // A badge of our own instead of a picture set, which would belong to somebody.
  symbol(
    'sticker',
    { defaults: { glyph: 'rocket', color: ORANGE, size: 64, angle: 0 }, props: [{ key: 'color', label: 'dr.color', kind: 'color', opacity: true }, ...sizeProps] },
    (s, c) => [
      poly(ellipsePts(c, s.size / 2, s.size / 2), { closed: true, fill: '#ffffff', stroke: { color: 'rgba(0, 0, 0, 0.2)', width: 1 }, part: 'symbol' }),
      poly(ellipsePts(c, s.size * 0.45, s.size * 0.45), { closed: true, fill: s.color, part: 'symbol' }),
      glyph(s, c, s.size * 0.55, contrastText(s.color)),
    ],
  ),
);
