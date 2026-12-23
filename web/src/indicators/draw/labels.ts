import type { LabelObject } from '../../net/types';
import { drawMark, roundRect } from './marks';
import { fontOf, sizeToPx, textWidth, type Place, type Scope, type TipArea } from './place';

/** Which way the box lies from its point: -1, 0 or 1 to the right and down. */
const BUBBLES: Record<string, [number, number]> = {
  labelup: [0, 1],
  labeldown: [0, -1],
  left: [1, 0],
  right: [-1, 0],
  center: [0, 0],
  upperleft: [1, 1],
  upperright: [-1, 1],
  lowerleft: [1, -1],
  lowerright: [-1, -1],
};

/** Where on the canvas the label points. */
function anchor(s: Scope, p: Place, l: LabelObject): [number, number] | null {
  const x = p.timeToX(l.t, l.dx);
  if (x === null || x < -400 || x > s.width / s.hpr + 400) return null;
  if (l.yloc === 'abovebar' || l.yloc === 'belowbar') {
    const bar = p.barByTime(l.t);
    const y = bar ? p.priceToY(l.yloc === 'belowbar' ? bar.low : bar.high) : null;
    return y === null ? null : [x * s.hpr, (y + (l.yloc === 'belowbar' ? 5 : -5)) * s.vpr];
  }
  const y = l.y === undefined ? null : p.priceToY(l.y);
  return y === null || y < -400 || y * s.vpr > s.height + 400 ? null : [x * s.hpr, y * s.vpr];
}

export function drawLabel(s: Scope, p: Place, l: LabelObject, tips: TipArea[]): void {
  const at = anchor(s, p, l);
  if (!at) return;
  const [x, y] = at;
  const { ctx, hpr, vpr } = s;
  const px = sizeToPx(l.size);
  const font = fontOf(px * vpr, l);
  const lines = l.text ? l.text.split('\n') : [];
  const lineHeight = px * 1.25 * vpr;
  const textW = lines.reduce((w, t) => Math.max(w, textWidth(ctx, font, t)), 0);
  const textH = lines.length * lineHeight;

  const write = (cx: number, top: number, color: string): void => {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    ctx.textAlign = l.textAlign ?? 'center';
    const tx = l.textAlign === 'left' ? cx - textW / 2 : l.textAlign === 'right' ? cx + textW / 2 : cx;
    lines.forEach((t, i) => {
      const ty = top + lineHeight * (i + 0.5);
      if (l.style === 'outline' && l.color) {
        ctx.strokeStyle = l.color;
        ctx.lineWidth = 3 * hpr;
        ctx.lineJoin = 'round';
        ctx.strokeText(t, tx, ty);
      }
      ctx.fillText(t, tx, ty);
    });
  };
  const tip = (left: number, top: number, w: number, h: number): void => {
    tips.push({ left, top, right: left + w, bottom: top + h, text: l.tooltip ?? '' });
  };

  const way = BUBBLES[l.style];
  if (way) {
    const w = Math.max(textW + 10 * hpr, 12 * hpr);
    const h = Math.max(textH + 5 * vpr, 8 * vpr);
    const tail = 5 * hpr;
    const [dx, dy] = way;
    const corner = dx !== 0 && dy !== 0;
    const left = dx === 0 ? x - w / 2 : dx > 0 ? x + (corner ? 0 : tail) : x - w - (corner ? 0 : tail);
    const top = dy === 0 ? y - h / 2 : dy > 0 ? y + tail : y - h - tail;
    if (l.color) {
      ctx.fillStyle = l.color;
      roundRect(ctx, left, top, w, h, 3 * hpr);
      ctx.fill();
      if (dx || dy) {
        const bx = corner ? x + dx * tail : dx ? x + dx * (tail + 1) : x;
        const by = dy ? y + dy * (tail + 1) : y;
        ctx.beginPath();
        ctx.moveTo(x, y);
        if (corner) {
          ctx.lineTo(x, by + dy * 3 * hpr);
          ctx.lineTo(bx + dx * 2 * hpr, by);
        } else if (dx) {
          ctx.lineTo(bx, y - tail);
          ctx.lineTo(bx, y + tail);
        } else {
          ctx.lineTo(x - tail, by);
          ctx.lineTo(x + tail, by);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
    if (l.textColor) write(left + w / 2, top + (h - textH) / 2, l.textColor);
    tip(left, Math.min(top, y), w, h + (dy ? tail : 0));
    return;
  }

  if (l.style === 'none' || l.style === 'outline') {
    const top = l.yloc === 'belowbar' ? y : l.yloc === 'abovebar' ? y - textH : y - textH / 2;
    if (l.textColor) write(x, top, l.textColor);
    tip(x - textW / 2, top, textW, textH);
    return;
  }
  // A shape, its text beside it on the side it does not point to.
  const r = Math.max(4, px * 0.55) * hpr;
  if (l.color) drawMark(s, l.style, x, y, r, l.color);
  const below = l.style === 'arrowup' || l.style === 'triangleup' || l.yloc === 'belowbar';
  if (l.textColor) write(x, below ? y + r * 1.3 : y - r * 1.3 - textH, l.textColor);
  const w = Math.max(textW, 2 * r);
  tip(x - w / 2, below ? y - r : y - r - textH, w, 2 * r + textH);
}
