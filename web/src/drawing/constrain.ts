import type { GeoCtx } from './context';
import { dist, type Pt } from './geometry';
import type { Anchor } from './model';

type Constrain = (pts: Anchor[], i: number, ctx: GeoCtx, shift: boolean) => Anchor[];

const replace = (pts: Anchor[], i: number, a: Anchor): Anchor[] => pts.map((p, k) => (k === i ? a : p));
const partner = (pts: Anchor[], i: number): Anchor | undefined => pts[i === 0 ? 1 : i - 1];

/** Nearest multiple of 45° seen from `from`; whole bars, and the price follows them exactly. */
export function to45(from: Pt, to: Pt, ctx: GeoCtx): Anchor {
  const step = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / (Math.PI / 4));
  const flat = step % 4 === 0;
  const upright = step % 2 === 0 && !flat;
  if (upright) return { t: ctx.t(from.x), p: ctx.p(to.y) };
  if (flat) return { t: ctx.t(to.x), p: ctx.p(from.y) };
  const t = ctx.t(from.x + (to.x - from.x));
  const dx = Math.abs(ctx.x(t) - from.x);
  return { t, p: ctx.p(from.y + dx * Math.sign(to.y - from.y)) };
}

/** Lines: level, upright or diagonal. */
export const angle45: Constrain = (pts, i, ctx, shift) => {
  const other = partner(pts, i);
  if (!shift || !other || i > 1) return pts;
  const a = to45({ x: ctx.x(other.t), y: ctx.y(other.p) }, { x: ctx.x(pts[i].t), y: ctx.y(pts[i].p) }, ctx);
  // Along a level line the other price is copied, not computed, so both ends are really equal.
  const flat = Math.abs(ctx.y(a.p) - ctx.y(other.p)) < 0.01;
  return replace(pts, i, flat ? { t: a.t, p: other.p } : a);
};

/** Like `angle45`, for tools where any later point may be constrained against the one before it. */
export const anglePath: Constrain = (pts, i, ctx, shift) => {
  const other = partner(pts, i);
  if (!shift || !other) return pts;
  return replace(pts, i, to45({ x: ctx.x(other.t), y: ctx.y(other.p) }, { x: ctx.x(pts[i].t), y: ctx.y(pts[i].p) }, ctx));
};

/** Boxes: equal sides on the screen. */
export const square: Constrain = (pts, i, ctx, shift) => {
  const other = pts[i === 0 ? 1 : 0];
  if (!shift || !other || i > 1) return pts;
  const [ox, oy] = [ctx.x(other.t), ctx.y(other.p)];
  const [x, y] = [ctx.x(pts[i].t), ctx.y(pts[i].p)];
  const t = Math.abs(x - ox) >= ctx.spacing / 2 ? pts[i].t : ctx.t(ox + Math.sign(x - ox || 1) * Math.abs(y - oy));
  const side = Math.abs(ctx.x(t) - ox);
  return replace(pts, i, { t, p: ctx.p(oy + side * Math.sign(y - oy || 1)) });
};

/** The third point at the same distance from the first two's middle: ellipse → circle. */
export const roundEllipse: Constrain = (pts, i, ctx, shift) => {
  if (!shift || i !== 2 || pts.length < 3) return shift ? angle45(pts, i, ctx, shift) : pts;
  const [a, b, c] = pts.map((p) => ({ x: ctx.x(p.t), y: ctx.y(p.p) }));
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const r = dist(a, b) / 2;
  const len = dist(m, c) || 1;
  return replace(pts, 2, { t: ctx.tf(m.x + ((c.x - m.x) / len) * r), p: ctx.p(m.y + ((c.y - m.y) / len) * r) });
};
