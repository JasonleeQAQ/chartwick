import type { LineFillObject, LineObject, PolylineObject } from '../../net/types';
import { setStrokeDash, type Place, type Scope } from './place';

interface Ends {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** A line's ends in canvas pixels, gone on to the sides of the pane where it is extended. */
export function lineEnds(ln: LineObject, p: Place, s: Pick<Scope, 'hpr' | 'vpr' | 'width'>): Ends | null {
  const ax = p.timeToX(ln.t1, ln.dx1);
  const bx = p.timeToX(ln.t2, ln.dx2);
  const ay = p.priceToY(ln.y1);
  const by = p.priceToY(ln.y2);
  if (ax === null || bx === null || ay === null || by === null) return null;
  const e = { x1: ax * s.hpr, y1: ay * s.vpr, x2: bx * s.hpr, y2: by * s.vpr };
  if (e.x1 === e.x2) return e;
  const slope = (e.y2 - e.y1) / (e.x2 - e.x1);
  const at = (x: number): number => e.y1 + slope * (x - e.x1);
  // Left and right are of the pane, whichever end the script gave first.
  const flip = e.x1 > e.x2;
  const goLeft = ln.extend === 'left' || ln.extend === 'both';
  const goRight = ln.extend === 'right' || ln.extend === 'both';
  const out = { ...e };
  if (goLeft && Math.min(e.x1, e.x2) > 0) {
    if (flip) [out.x2, out.y2] = [0, at(0)];
    else [out.x1, out.y1] = [0, at(0)];
  }
  if (goRight && Math.max(e.x1, e.x2) < s.width) {
    if (flip) [out.x1, out.y1] = [s.width, at(s.width)];
    else [out.x2, out.y2] = [s.width, at(s.width)];
  }
  return out;
}

const outside = (e: Ends, width: number): boolean => Math.max(e.x1, e.x2) < -20 || Math.min(e.x1, e.x2) > width + 20;

export function drawLineObject(s: Scope, p: Place, ln: LineObject): void {
  const e = ln.color ? lineEnds(ln, p, s) : null;
  if (!e || !ln.color || outside(e, s.width)) return;
  const { ctx, hpr } = s;
  ctx.strokeStyle = ln.color;
  ctx.fillStyle = ln.color;
  ctx.lineWidth = Math.max(1, ln.width * hpr);
  setStrokeDash(ctx, ln.style, hpr, ln.width);
  ctx.beginPath();
  ctx.moveTo(e.x1, e.y1);
  ctx.lineTo(e.x2, e.y2);
  ctx.stroke();
  ctx.setLineDash([]);
  const size = (5 + ln.width * 2) * hpr;
  if (ln.style === 'arrow_right' || ln.style === 'arrow_both') arrowHead(ctx, e.x1, e.y1, e.x2, e.y2, size);
  if (ln.style === 'arrow_left' || ln.style === 'arrow_both') arrowHead(ctx, e.x2, e.y2, e.x1, e.y1, size);
}

function arrowHead(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, size: number): void {
  const a = Math.atan2(y2 - y1, x2 - x1);
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - size * Math.cos(a - 0.45), y2 - size * Math.sin(a - 0.45));
  ctx.lineTo(x2 - size * Math.cos(a + 0.45), y2 - size * Math.sin(a + 0.45));
  ctx.closePath();
  ctx.fill();
}

export function drawLineFill(s: Scope, p: Place, f: LineFillObject): void {
  const a = lineEnds(f.a, p, s);
  const b = lineEnds(f.b, p, s);
  if (!a || !b || (outside(a, s.width) && outside(b, s.width))) return;
  s.ctx.fillStyle = f.color;
  s.ctx.beginPath();
  s.ctx.moveTo(a.x1, a.y1);
  s.ctx.lineTo(a.x2, a.y2);
  s.ctx.lineTo(b.x2, b.y2);
  s.ctx.lineTo(b.x1, b.y1);
  s.ctx.closePath();
  s.ctx.fill();
}

type Pt = [number, number];

/** Control points of a smooth curve through pts, two for each piece. */
export function curveThrough(pts: readonly Pt[], closed: boolean): Array<[Pt, Pt]> {
  const n = pts.length;
  const at = (i: number): Pt => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  const out: Array<[Pt, Pt]> = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    out.push([
      [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6],
      [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6],
    ]);
  }
  return out;
}

export function drawPolyline(s: Scope, p: Place, pl: PolylineObject): void {
  const pts: Pt[] = [];
  for (const q of pl.points) {
    const x = p.timeToX(q.t, q.dx);
    const y = p.priceToY(q.p);
    if (x !== null && y !== null) pts.push([x * s.hpr, y * s.vpr]);
  }
  if (pts.length < 2) return;
  const xs = pts.map((q) => q[0]);
  if (Math.max(...xs) < 0 || Math.min(...xs) > s.width) return;
  const { ctx } = s;
  const closed = Boolean(pl.closed);
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  if (pl.curved) {
    curveThrough(pts, closed).forEach(([c1, c2], i) => {
      const to = pts[(i + 1) % pts.length];
      ctx.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], to[0], to[1]);
    });
  } else pts.slice(1).forEach(([x, y]) => ctx.lineTo(x, y));
  if (closed) ctx.closePath();
  if (pl.fillColor) {
    ctx.fillStyle = pl.fillColor;
    ctx.fill();
  }
  if (pl.lineColor) {
    ctx.strokeStyle = pl.lineColor;
    ctx.lineWidth = Math.max(1, pl.lineWidth * s.hpr);
    setStrokeDash(ctx, pl.lineStyle, s.hpr, pl.lineWidth);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  const n = pts.length;
  const size = (5 + pl.lineWidth * 2) * s.hpr;
  ctx.fillStyle = pl.lineColor || 'transparent';
  if (pl.lineStyle === 'arrow_right' || pl.lineStyle === 'arrow_both') arrowHead(ctx, ...pts[n - 2], ...pts[n - 1], size);
  if (pl.lineStyle === 'arrow_left' || pl.lineStyle === 'arrow_both') arrowHead(ctx, ...pts[1], ...pts[0], size);
}
