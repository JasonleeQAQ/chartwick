import { withAlpha } from '../../ui/color';
import { toPt } from '../context';
import { ellipsePts, type Pt } from '../geometry';
import { defineTools, strokeOf, styleOf, type Style, type ToolDef } from '../registry';
import { line, poly, type Shape } from '../shapes';
import { fillDefaults, fillProps, lineDefaults, lineProps, PURPLE } from '../style';

/** Repeats closer together than this many pixels would only be a grey area. */
const MIN_STEP = 3;

const cycle = (id: string, more: Pick<ToolDef, 'geometry' | 'defaults' | 'props'> & Partial<ToolDef>): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'patterns',
  section: 'dr.section.cycles',
  points: 2,
  ...more,
});

/** First and last repeat that reach into a pane of width w. */
function repeats(x0: number, step: number, w: number, both = false): [number, number] {
  const [a, b] = [(0 - x0) / step, (w - x0) / step].sort((p, q) => p - q);
  return [Math.max(both ? -Infinity : 0, Math.floor(a) - 1), Math.ceil(b) + 1];
}

defineTools(
  cycle('cyclic', {
    defaults: lineDefaults('#80ccdb', 1),
    props: lineProps,
    geometry: (d, ctx) => {
      const s = styleOf(d);
      const [a, b] = d.points.map((p) => toPt(ctx, p));
      if (!b) return [];
      const out: Shape[] = [];
      const step = b.x - a.x;
      const up = (x: number, i: number): Shape => line({ x, y: 0 }, { x, y: ctx.h }, strokeOf(s), { extA: true, extB: true, part: `cycle:${i}` });
      if (Math.abs(step) < MIN_STEP) out.push(up(a.x, 0));
      else for (let [i, to] = repeats(a.x, step, ctx.w); i <= to; i++) out.push(up(a.x + step * i, i));
      if (ctx.active) out.push(line(a, b, { ...strokeOf(s), dash: 'dashed' }));
      return out;
    },
  }),
  cycle('timecycles', {
    defaults: { ...lineDefaults('#159980', 1), ...fillDefaults(withAlpha('#6aa84f', 0.2)) },
    props: [...lineProps, ...fillProps],
    geometry: (d, ctx) => {
      const s = styleOf<Style>(d);
      const [a, b] = d.points.map((p) => toPt(ctx, p));
      if (!b) return [];
      const step = b.x - a.x;
      if (Math.abs(step) < MIN_STEP) return [line(a, b, strokeOf(s))];
      const r = Math.abs(step) / 2;
      const out: Shape[] = [];
      for (let [i, to] = repeats(a.x, step, ctx.w); i <= to; i++) {
        const arc = ellipsePts({ x: a.x + step * (i + 0.5), y: a.y }, r, r, 0, Math.PI, 2 * Math.PI);
        out.push(poly(arc, { stroke: strokeOf(s), fill: s.fill ? s.fillColor : undefined, part: `cycle:${i}` }));
      }
      return out;
    },
  }),
  cycle('sine', {
    defaults: lineDefaults(PURPLE, 2),
    props: lineProps,
    geometry: (d, ctx) => {
      const s = styleOf(d);
      const [a, b] = d.points.map((p) => toPt(ctx, p));
      if (!b) return [];
      const half = b.x - a.x;
      if (Math.abs(half) < MIN_STEP) return [line(a, b, strokeOf(s))];
      const m = (a.y + b.y) / 2;
      // From a crest to the next trough is half a period; the wave goes on to both edges.
      const step = Math.max(1, Math.min(4, Math.abs(half) / 24));
      const pts: Pt[] = [];
      for (let x = -10; x <= ctx.w + 10; x += step) pts.push({ x, y: m + (a.y - m) * Math.cos((Math.PI * (x - a.x)) / half) });
      return [poly(pts, { stroke: strokeOf(s) })];
    },
  }),
);
