import { withAlpha } from '../../ui/color';
import { angle45 } from '../constrain';
import { toPt } from '../context';
import { add, dist, lerp, mul, normal, type Pt } from '../geometry';
import { defineTools, styleOf, type Style, type ToolDef } from '../registry';
import { poly, text, type TextShape } from '../shapes';
import { BLUE, fontProps, GREEN, RED, textDefaults } from '../style';

const colorOnly = [{ key: 'color', label: 'dr.color', kind: 'color' as const, opacity: true }];

/** Shaft and head as one outline from tail to tip. */
export function arrowOutline(tail: Pt, tip: Pt, half: number, head: number): Pt[] {
  const len = dist(tail, tip);
  if (len < 1) return [];
  const n = normal(tail, tip);
  const neck = lerp(tail, tip, Math.max(0, 1 - head / len));
  const wide = half * 2.4;
  return [
    add(tail, mul(n, half * 0.35)),
    add(neck, mul(n, half)),
    add(neck, mul(n, wide)),
    tip,
    add(neck, mul(n, -wide)),
    add(neck, mul(n, -half)),
    add(tail, mul(n, -half * 0.35)),
  ];
}

const mark = (dir: 'up' | 'down' | 'left' | 'right', color: string): ToolDef => {
  // Direction the arrow points to; its tip is at the anchor.
  const [dx, dy] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[dir];
  const place: Partial<TextShape> =
    dir === 'up' ? { h: 'center', v: 'top' } : dir === 'down' ? { h: 'center', v: 'bottom' } : dir === 'left' ? { h: 'left', v: 'middle' } : { h: 'right', v: 'middle' };
  return {
    id: `arrow${dir}`,
    title: `tool.arrow${dir}`,
    icon: `draw-arrow${dir}`,
    group: 'shapes',
    section: 'dr.section.arrows',
    points: 1,
    text: 'label',
    defaults: { color, ...textDefaults() },
    props: [...colorOnly, ...fontProps],
    reach: () => 300,
    geometry: (d, ctx) => {
      const s = styleOf(d);
      const tip = toPt(ctx, d.points[0]);
      const tail = { x: tip.x - dx * 22, y: tip.y - dy * 22 };
      const out = [poly(arrowOutline(tail, tip, 5, 11).map((p, i) => (i === 0 || i === 6 ? add(p, { x: dy * (i ? 3 : -3), y: dx * (i ? -3 : 3) }) : p)), { closed: true, fill: s.color })];
      return d.text
        ? [...out, text(tail.x - dx * 4, tail.y - dy * 4, d.text, s.fontSize, s.textColor || s.color, { ...place, bold: s.bold, italic: s.italic, part: 'text' })]
        : out;
    },
  };
};

defineTools(
  {
    id: 'arrowmarker',
    title: 'tool.arrowmarker',
    icon: 'draw-arrowmarker',
    group: 'shapes',
    section: 'dr.section.arrows',
    points: 2,
    text: 'label',
    constrain: angle45,
    defaults: { color: BLUE, ...textDefaults({ bold: true }) },
    props: [...colorOnly, ...fontProps],
    reach: () => 300,
    geometry: (d, ctx) => {
      const s = styleOf<Style>(d);
      const [a, b] = d.points.map((p) => toPt(ctx, p));
      if (!b) return [];
      const len = dist(a, b);
      const half = Math.max(2, Math.min(16, len / 12));
      const out = [poly(arrowOutline(a, b, half, Math.min(len, half * 4)), { closed: true, fill: s.color })];
      if (!d.text) return out;
      const right = b.x >= a.x;
      return [...out, text(a.x + (right ? -6 : 6), a.y, d.text, s.fontSize, s.textColor || s.color, { h: right ? 'right' : 'left', v: 'middle', bold: s.bold, italic: s.italic, part: 'text' })];
    },
  },
  mark('up', GREEN),
  mark('down', RED),
  mark('left', BLUE),
  mark('right', BLUE),
);

export const soft = (color: string): string => withAlpha(color, 0.2);
