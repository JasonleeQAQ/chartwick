import { parseColor, toHex, withAlpha } from '../../ui/color';
import { FONT } from '../theme';
import { compact } from './draw';
import type { Footprint } from './footprint';

export type FootprintMode = 'bidask' | 'delta' | 'total' | 'ladder';

export interface FootprintStyle {
  mode: FootprintMode;
  up: string;
  down: string;
  /** Cells of the total, by how full they are */
  neutral: string;
  poc: string;
  text: string;
  imbalances: boolean;
  showPoc: boolean;
  showArea: boolean;
}

export interface FootprintRect {
  /** Middle of the bar and width of its cells, in CSS pixels */
  x: number;
  width: number;
  y(price: number): number;
  height: number;
  hpr: number;
  vpr: number;
}

/** Cells this wide and high can hold text. */
export const readable = (width: number, rowPx: number): boolean => width >= 44 && rowPx >= 9;

/** Between two colours: marked numbers stay legible on cells of the same hue. */
function blend(a: string, b: string): string {
  const [x, y] = [parseColor(a), parseColor(b)];
  if (!x || !y) return a;
  const mid = (k: 'r' | 'g' | 'b'): number => Math.round(x[k] * 0.55 + y[k] * 0.45);
  return toHex({ r: mid('r'), g: mid('g'), b: mid('b'), a: 1 });
}

/** One bar's volume by price; `max` is the fullest row on screen, so that bars compare. */
export function drawFootprint(ctx: CanvasRenderingContext2D, f: Footprint, r: FootprintRect, s: FootprintStyle, max: number): void {
  const { hpr, vpr } = r;
  const left = Math.round((r.x - r.width / 2) * hpr);
  const right = Math.max(left + 1, Math.round((r.x + r.width / 2) * hpr));
  const mid = Math.round((left + right) / 2);
  if (f.rows.length === 0 || !(max > 0)) return;
  const rowPx = Math.abs(r.y(f.rows[0].price) - r.y(f.rows[0].price + f.step));
  const text = readable(r.width, rowPx);
  const marked = { up: blend(s.up, s.text), down: blend(s.down, s.text) };
  let plain = '';
  const say = (value: number, x: number, y: number, color?: string): void => {
    ctx.font = color ? `bold ${plain}` : plain;
    ctx.fillStyle = color ?? s.text;
    ctx.fillText(compact(value), x, y);
  };
  const gap = rowPx * vpr >= 4 ? 1 : 0;
  if (text) {
    const size = Math.min(12, rowPx - 1.5, r.width / 7);
    plain = `${Math.round(size * vpr)}px ${FONT}`;
    ctx.textBaseline = 'middle';
  }
  const shade = (color: string, share: number): string => withAlpha(color, 0.08 + 0.42 * Math.min(1, Math.max(0, share)));
  f.rows.forEach((row, i) => {
    const a = Math.round(r.y(row.price + f.step) * vpr);
    const b = Math.round(r.y(row.price) * vpr);
    const top = Math.min(a, b);
    const h = Math.max(1, Math.abs(b - a) - gap);
    if (top > r.height * vpr || top + h < 0) return;
    const sum = row.bought + row.sold;
    const delta = row.bought - row.sold;
    if (s.mode === 'bidask') {
      ctx.fillStyle = shade(s.down, (row.sold / max) * 1.6);
      ctx.fillRect(left, top, mid - left, h);
      ctx.fillStyle = shade(s.up, (row.bought / max) * 1.6);
      ctx.fillRect(mid, top, right - mid, h);
    } else if (s.mode === 'ladder') {
      const half = (right - left) / 2 / max;
      ctx.fillStyle = withAlpha(s.down, 0.55);
      ctx.fillRect(mid - row.sold * half, top, row.sold * half, h);
      ctx.fillStyle = withAlpha(s.up, 0.55);
      ctx.fillRect(mid, top, row.bought * half, h);
    } else {
      ctx.fillStyle = s.mode === 'total' ? shade(s.neutral, sum / max) : shade(delta >= 0 ? s.up : s.down, Math.abs(delta) / max);
      ctx.fillRect(left, top, right - left, h);
    }
    if (s.imbalances && row.stacked) {
      const w = Math.max(2, Math.round(3 * hpr));
      ctx.fillStyle = row.buyImbalance ? s.up : s.down;
      ctx.fillRect(row.buyImbalance ? right - w : left, top, w, h);
    }
    if (text) {
      const y = top + h / 2;
      if (s.mode === 'bidask' || s.mode === 'ladder') {
        const pad = 4 * hpr;
        ctx.textAlign = 'right';
        say(row.sold, mid - pad, y, s.imbalances && row.sellImbalance ? marked.down : undefined);
        ctx.textAlign = 'left';
        say(row.bought, mid + pad, y, s.imbalances && row.buyImbalance ? marked.up : undefined);
      } else {
        ctx.textAlign = 'center';
        say(s.mode === 'delta' ? delta : sum, mid, y);
      }
    }
    if (s.showPoc && i === f.pocRow && r.width >= 6) {
      ctx.strokeStyle = s.poc;
      ctx.lineWidth = Math.max(1, Math.round(vpr));
      ctx.strokeRect(left + 0.5, top + 0.5, right - left - 1, Math.max(1, h - 1));
    }
  });
  if (s.showArea && r.width >= 10) {
    const top = r.y(f.rows[f.vahRow].price + f.step) * vpr;
    const bottom = r.y(f.rows[f.valRow].price) * vpr;
    ctx.fillStyle = withAlpha(s.poc, 0.7);
    ctx.fillRect(left - Math.round(3 * hpr), top, Math.max(1, Math.round(1.5 * hpr)), bottom - top);
  }
}
