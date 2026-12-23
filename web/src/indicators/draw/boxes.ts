import type { BoxObject } from '../../net/types';
import { fontOf, setStrokeDash, sizeToPx, textWidth, wrapText, type Place, type Scope, type TipArea } from './place';

const LINE = 1.25;

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The box on the canvas, reaching to the sides of the pane where it is extended; null when it cannot be seen. */
export function boxRect(b: BoxObject, p: Place, s: Pick<Scope, 'hpr' | 'vpr' | 'width' | 'height'>): Rect | null {
  const x1 = p.timeToX(b.t1, b.dx1);
  const x2 = p.timeToX(b.t2, b.dx2);
  const y1 = p.priceToY(b.top);
  const y2 = p.priceToY(b.bottom);
  if (x1 === null || x2 === null || y1 === null || y2 === null) return null;
  let left = Math.min(x1, x2) * s.hpr;
  let right = Math.max(x1, x2) * s.hpr;
  // Beyond the sides, so that the border of an open end is not seen.
  if (b.extend === 'left' || b.extend === 'both') left = Math.min(left, -10);
  if (b.extend === 'right' || b.extend === 'both') right = Math.max(right, s.width + 10);
  const top = Math.min(y1, y2) * s.vpr;
  const bottom = Math.max(y1, y2) * s.vpr;
  if (right < -10 || left > s.width + 10 || bottom < -10 || top > s.height + 10) return null;
  return { left, top, width: Math.max(right - left, 1), height: Math.max(bottom - top, 1) };
}

export function drawBox(s: Scope, p: Place, b: BoxObject, tips: TipArea[]): void {
  const r = boxRect(b, p, s);
  if (!r) return;
  const { ctx, hpr } = s;
  if (b.bg) {
    ctx.fillStyle = b.bg;
    ctx.fillRect(r.left, r.top, r.width, r.height);
  }
  if (b.border && (b.borderWidth ?? 1) > 0) {
    ctx.strokeStyle = b.border;
    ctx.lineWidth = Math.max(1, (b.borderWidth ?? 1) * hpr);
    setStrokeDash(ctx, b.borderStyle, hpr, b.borderWidth);
    ctx.strokeRect(r.left, r.top, r.width, r.height);
    ctx.setLineDash([]);
  }
  if (b.text) drawBoxText(s, b, r);
  if (b.tooltip) tips.push({ left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + r.height, text: b.tooltip });
}

/** Text lines that fit, and their size: `auto` is as large as the box allows. */
export function fitText(b: BoxObject, width: number, height: number, measure: (px: number, text: string) => number): { px: number; lines: string[] } {
  const text = b.text ?? '';
  const at = (px: number): string[] => (b.wrap ? wrapText(text, width, (x) => measure(px, x)) : text.split('\n'));
  if (b.textSize && b.textSize !== 'auto') {
    const px = sizeToPx(b.textSize);
    return { px, lines: at(px) };
  }
  for (let px = 28; px > 5; px -= px > 14 ? 2 : 1) {
    const lines = at(px);
    if (lines.length * px * LINE <= height && lines.every((l) => measure(px, l) <= width)) return { px, lines };
  }
  return { px: 5, lines: at(5) };
}

function drawBoxText(s: Scope, b: BoxObject, r: Rect): void {
  const { ctx, vpr, hpr } = s;
  const pad = 3 * hpr;
  // An extended box writes in the part that can be seen.
  const left = Math.max(r.left, 0);
  const right = Math.min(r.left + r.width, s.width);
  if (right - left < 4 * hpr) return;
  const extended = Boolean(b.extend && b.extend !== 'none');
  const [x1, x2] = extended ? [left, right] : [r.left, r.left + r.width];
  const { px, lines } = fitText(b, x2 - x1 - 2 * pad, r.height, (size, t) => textWidth(ctx, fontOf(size * vpr, b), t));
  ctx.font = fontOf(px * vpr, b);
  ctx.fillStyle = b.textColor || '#d1d4dc';
  ctx.textBaseline = 'middle';
  ctx.textAlign = b.hAlign === 'left' ? 'left' : b.hAlign === 'right' ? 'right' : 'center';
  const x = b.hAlign === 'left' ? x1 + pad : b.hAlign === 'right' ? x2 - pad : (x1 + x2) / 2;
  const h = px * LINE * vpr;
  const total = lines.length * h;
  const y = b.vAlign === 'top' ? r.top + pad / 2 : b.vAlign === 'bottom' ? r.top + r.height - total - pad / 2 : r.top + (r.height - total) / 2;
  lines.forEach((l, i) => ctx.fillText(l, x, y + h * (i + 0.5)));
}
