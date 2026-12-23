import type { ShapeResult } from '../../net/types';
import { sourceIndex } from '../data';
import { drawMark, roundRect } from './marks';
import { fontOf, sizeToPx, textWidth, type Place, type Scope } from './place';

const RADIUS: Record<string, number> = { tiny: 3, small: 4.5, normal: 7, large: 11, huge: 17 };

const largest = new WeakMap<ShapeResult['points'], number>();
const times = new WeakMap<ShapeResult['points'], number[]>();

/** The marks of one plotshape(), plotchar() or plotarrow(). */
export function drawShapes(s: Scope, p: Place, sh: ShapeResult, visible: readonly number[]): void {
  let ts = times.get(sh.points);
  if (!ts) times.set(sh.points, (ts = sh.points.map((x) => x.t)));
  const last = visible[visible.length - 1];
  for (let i = sourceIndex(ts, visible[0] - 1) + 1; i < ts.length && ts[i] <= last; i++) {
    if (sh.arrow) drawArrow(s, p, sh, i);
    else drawShape(s, p, sh, i);
  }
}

function height(s: Scope, p: Place, sh: ShapeResult, i: number, gap: number): number | null {
  const pt = sh.points[i];
  switch (sh.location) {
    case 'absolute': {
      const y = pt.v === undefined ? null : p.priceToY(pt.v);
      return y === null ? null : y * s.vpr;
    }
    case 'top':
      return gap + 4 * s.vpr;
    case 'bottom':
      return s.height - gap - 4 * s.vpr;
  }
  const bar = p.barByTime(pt.t);
  const below = sh.location === 'belowbar';
  const y = bar ? p.priceToY(below ? bar.low : bar.high) : null;
  return y === null ? null : y * s.vpr + (below ? gap : -gap);
}

function drawShape(s: Scope, p: Place, sh: ShapeResult, i: number): void {
  const pt = sh.points[i];
  const cx = p.timeToX(pt.t);
  if (cx === null) return;
  const { ctx, hpr, vpr } = s;
  const x = cx * hpr;
  const color = pt.c || sh.color || '';
  const textColor = pt.tc || sh.textColor || '';
  const auto = Math.max(3, Math.min(6, p.spacing * 0.45));
  const r = (RADIUS[sh.size] ?? auto) * hpr;
  const lines = sh.text ? sh.text.split('\n') : [];
  const up = sh.location === 'belowbar' || sh.location === 'top';

  if (sh.style === 'labelup' || sh.style === 'labeldown') {
    const px = sizeToPx(sh.size, 10);
    const font = fontOf(px * vpr);
    const lh = px * 1.25 * vpr;
    const w = Math.max(lines.reduce((m, t) => Math.max(m, textWidth(ctx, font, t)), 0) + 8 * hpr, 2 * r);
    const h = Math.max(lines.length * lh + 4 * vpr, 1.4 * r);
    const tail = 4 * vpr;
    const dir = sh.style === 'labelup' ? 1 : -1;
    const y = height(s, p, sh, i, sh.location === 'top' || sh.location === 'bottom' ? ((dir > 0) === (sh.location === 'top') ? 0 : h + tail) : 4 * vpr);
    if (y === null || !color) return;
    const top = dir > 0 ? y + tail : y - tail - h;
    ctx.fillStyle = color;
    roundRect(ctx, x - w / 2, top, w, h, 3 * hpr);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - tail, y + dir * (tail + 1));
    ctx.lineTo(x + tail, y + dir * (tail + 1));
    ctx.closePath();
    ctx.fill();
    write(s, lines, font, lh, x, top + (h - lines.length * lh) / 2, textColor);
    return;
  }

  const y = height(s, p, sh, i, r + 4 * vpr);
  if (y === null) return;
  if (sh.style === 'char') {
    ctx.font = fontOf(r * 2.4);
    ctx.fillStyle = color || 'transparent';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(sh.char ?? '', x, y);
  } else if (color) drawMark(s, sh.style, x, y, r, color);
  if (lines.length === 0) return;
  const px = sizeToPx(sh.size, 10);
  const lh = px * 1.25 * vpr;
  write(s, lines, fontOf(px * vpr), lh, x, up ? y + r + 2 * vpr : y - r - 2 * vpr - lines.length * lh, textColor);
}

function write(s: Scope, lines: string[], font: string, lh: number, x: number, top: number, color: string): void {
  if (!color) return;
  s.ctx.font = font;
  s.ctx.fillStyle = color;
  s.ctx.textAlign = 'center';
  s.ctx.textBaseline = 'middle';
  lines.forEach((t, i) => s.ctx.fillText(t, x, top + lh * (i + 0.5)));
}

/** Up from below the bar for positive values, down from above for negative ones, as long as the value is large. */
function drawArrow(s: Scope, p: Place, sh: ShapeResult, i: number): void {
  const pt = sh.points[i];
  const x = p.timeToX(pt.t);
  const bar = p.barByTime(pt.t);
  const v = pt.v ?? 0;
  const color = pt.c || sh.color;
  if (x === null || !bar || !color || v === 0) return;
  let max = largest.get(sh.points);
  if (max === undefined) largest.set(sh.points, (max = sh.points.reduce((m, q) => Math.max(m, Math.abs(q.v ?? 0)), 0)));
  const least = sh.minHeight ?? 5;
  const most = Math.max(sh.maxHeight ?? 100, least);
  const len = (least + (max > 0 ? Math.abs(v) / max : 0) * (most - least)) * s.vpr;
  const dir = v > 0 ? 1 : -1;
  const edge = p.priceToY(v > 0 ? bar.low : bar.high);
  if (edge === null) return;
  const y = (edge + dir * 3) * s.vpr;
  const half = Math.max(2, Math.min(9, p.spacing * 0.45)) * s.hpr;
  const head = Math.min(len * 0.6, half * 1.3);
  const { ctx } = s;
  const cx = x * s.hpr;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, y);
  ctx.lineTo(cx + half, y + dir * head);
  ctx.lineTo(cx + half * 0.4, y + dir * head);
  ctx.lineTo(cx + half * 0.4, y + dir * len);
  ctx.lineTo(cx - half * 0.4, y + dir * len);
  ctx.lineTo(cx - half * 0.4, y + dir * head);
  ctx.lineTo(cx - half, y + dir * head);
  ctx.closePath();
  ctx.fill();
}
