import type { GeoCtx } from './context';
import { toPt } from './context';
import { distToSegment, type Pt } from './geometry';
import type { Anchor, Drawing } from './model';
import { styleOf, tool, type Handle } from './registry';

/** Where the grips of a drawing are. */
export function handlesOf(d: Drawing, ctx: GeoCtx): Handle[] {
  const def = tool(d.tool);
  if (!def) return [];
  if (def.handles) return def.handles(d, ctx);
  if (def.screen) return d.points.map((p, i) => ({ id: `p${i}`, x: p.t * ctx.w, y: p.p * ctx.h }));
  return d.points.map((p, i) => ({ id: `p${i}`, ...(def.exact ? { x: ctx.xf(p.t), y: ctx.y(p.p) } : toPt(ctx, p)) }));
}

/** Anchors whose own scale is gone, in the middle of this one: upside up, flat stays flat. */
export function midway(points: readonly Anchor[], ctx: GeoCtx): Anchor[] {
  const ps = points.map((a) => a.p);
  const [low, high] = [Math.min(...ps), Math.max(...ps)];
  return points.map((a) => {
    const p = ctx.p(ctx.h * (high > low ? 0.7 - (0.4 * (a.p - low)) / (high - low) : 0.5));
    return Number.isFinite(p) ? { t: a.t, p } : a;
  });
}

export interface Snap {
  /** Turns a place on the screen into an anchor: magnet, whole bars, whole ticks */
  anchor(p: Pt, exact: boolean): Anchor;
}

/** A context whose way back from the screen goes through the magnet, for tools that place grips themselves. */
function snapped(ctx: GeoCtx, to: Pt, snap: Snap): { ctx: GeoCtx; to: Pt } {
  const a = snap.anchor(to, true);
  return { ctx, to: { x: ctx.xf(a.t), y: ctx.y(a.p) } };
}

/** The drawing with one grip moved to a place on the screen. */
export function dragHandle(d: Drawing, handle: string, to: Pt, ctx: GeoCtx, snap: Snap, shift: boolean): Drawing {
  const def = tool(d.tool);
  if (!def) return d;
  if (def.moveHandle && handlesOf(d, ctx).some((h) => h.id === handle)) {
    const q = snapped(ctx, to, snap);
    return { ...d, ...def.moveHandle(d, handle, q.to, q.ctx, shift) };
  }
  const i = Number(handle.slice(1));
  if (!d.points[i]) return d;
  if (def.screen) {
    const at = { t: clamp01(to.x / ctx.w), p: clamp01(to.y / ctx.h) };
    return { ...d, points: d.points.map((p, k) => (k === i ? at : p)) };
  }
  const points = d.points.map((p, k) => (k === i ? snap.anchor(to, def.exact ?? false) : p));
  return { ...d, points: def.constrain?.(points, i, ctx, shift) ?? points };
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** The drawing moved by whole bars and by pixels up or down. */
export function moveBy(d: Drawing, bars: number, dy: number, ctx: GeoCtx, round: (p: number) => number = (p) => p): Drawing {
  if (bars === 0 && dy === 0) return d;
  if (tool(d.tool)?.screen) {
    const dx = (bars * ctx.spacing) / ctx.w;
    return { ...d, points: d.points.map((p) => ({ t: clamp01(p.t + dx), p: clamp01(p.p + dy / ctx.h) })) };
  }
  const exact = tool(d.tool)?.exact ?? false;
  const moved: Drawing = {
    ...d,
    points: d.points.map((a) => {
      let { t, p } = a;
      if (bars !== 0) t = exact ? ctx.tf(ctx.xf(t) + bars * ctx.spacing) : ctx.timeAt(ctx.index(t) + bars);
      if (dy !== 0) {
        const to = ctx.p(ctx.y(p) + dy);
        if (Number.isFinite(to)) p = round(to);
      }
      return { t, p };
    }),
  };
  return tool(d.tool)?.settle?.(moved, ctx, dy !== 0) ?? moved;
}

const spans = new WeakMap<readonly Anchor[], { t0: number; t1: number; p0: number; p1: number }>();
export function spanOfPoints(points: readonly Anchor[]): { t0: number; t1: number; p0: number; p1: number } {
  let s = spans.get(points);
  if (!s) {
    s = { t0: Infinity, t1: -Infinity, p0: Infinity, p1: -Infinity };
    for (const { t, p } of points) {
      s.t0 = Math.min(s.t0, t);
      s.t1 = Math.max(s.t1, t);
      s.p0 = Math.min(s.p0, p);
      s.p1 = Math.max(s.p1, p);
    }
    spans.set(points, s);
  }
  return s;
}

/** Certainly not on screen, judged by its anchors alone. */
export function offScreen(d: Drawing, ctx: GeoCtx): boolean {
  const def = tool(d.tool);
  if (!def || def.screen) return false;
  const reach = def.reach?.(d) ?? null;
  if (reach === null) return false;
  const s = spanOfPoints(d.points);
  const [x0, x1] = [ctx.x(s.t0), ctx.x(s.t1) + ctx.spacing];
  const [ya, yb] = [ctx.y(s.p0), ctx.y(s.p1)];
  const own = reach === 'own' ? Math.hypot(x1 - x0, ya - yb) + 60 : typeof reach === 'number' ? reach : reach.sides;
  const room = own + (styleOf(d).width ?? 1);
  if (x1 + room < 0 || x0 - room > ctx.w) return true;
  return typeof reach !== 'object' && (Math.max(ya, yb) + room < 0 || Math.min(ya, yb) - room > ctx.h);
}

/** Index of the point after which a new one at `at` belongs. */
export function nearestSegment(d: Drawing, at: Pt, ctx: GeoCtx): number {
  const pts = d.points.map((a) => toPt(ctx, a));
  const closed = (styleOf(d) as { closed?: boolean }).closed === true;
  let best = { i: Math.max(0, pts.length - 2), dist: Infinity };
  for (let i = 0; i < pts.length - (closed ? 0 : 1); i++) {
    const dist = distToSegment(at, pts[i], pts[(i + 1) % pts.length]);
    if (dist < best.dist) best = { i, dist };
  }
  return best.i;
}
