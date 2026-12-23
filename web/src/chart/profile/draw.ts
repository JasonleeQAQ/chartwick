import { FONT, dashOf } from '../theme';
import type { DevelopingPoint, Profile } from './engine';

export type VolumeMode = 'updown' | 'total' | 'delta';

export interface LevelStyle {
  show: boolean;
  color: string;
  width: number;
  style: string;
}

export interface ProfileStyle {
  mode: VolumeMode;
  /** Colours of bought / rising and sold / falling volume, inside the value area and outside */
  up: string;
  down: string;
  upOut: string;
  downOut: string;
  /** Rows in one colour, for mode 'total' */
  color: string;
  colorOut: string;
  poc: LevelStyle;
  vah: LevelStyle;
  val: LevelStyle;
  /** Volume written on the rows, where there is room */
  numbers: boolean;
  textColor: string;
  /** Behind the value area; empty for none */
  background?: string;
}

/** Where a profile goes. All lengths in CSS pixels; `hpr`, `vpr` lead to the canvas's own pixels. */
export interface ProfileRect {
  left: number;
  right: number;
  /** Edge the rows grow from */
  side: 'left' | 'right';
  /** Share of the width the fullest row takes; default 1 */
  fill?: number;
  /** x to which each level goes on; default: the other edge */
  pocTo?: number;
  vahTo?: number;
  valTo?: number;
  y(price: number): number;
  /** Height of the pane, to leave out what cannot be seen */
  height: number;
  hpr: number;
  vpr: number;
}

export const compact = (v: number): string => {
  const a = Math.abs(v);
  const cut = (n: number, unit: string): string => `${Number(n.toPrecision(3))}${unit}`;
  if (a >= 1e9) return cut(v / 1e9, 'B');
  if (a >= 1e6) return cut(v / 1e6, 'M');
  if (a >= 1e4) return cut(v / 1e3, 'K');
  return String(a >= 100 ? Math.round(v) : Number(v.toPrecision(3)));
};

/** A horizontal line on whole pixels. */
export function drawLevel(ctx: CanvasRenderingContext2D, x0: number, x1: number, y: number, s: LevelStyle, hpr: number, vpr: number): void {
  if (!s.show || !(x1 > x0)) return;
  const w = Math.max(1, Math.round(s.width * vpr));
  ctx.strokeStyle = s.color;
  ctx.lineWidth = w;
  ctx.setLineDash(dashOf(s.style).map((d) => d * hpr));
  ctx.beginPath();
  const at = Math.round(y * vpr) + (w % 2) / 2;
  ctx.moveTo(x0 * hpr, at);
  ctx.lineTo(x1 * hpr, at);
  ctx.stroke();
  ctx.setLineDash([]);
}

export type Part = 'rows' | 'lines';

/**
 * Draws a volume profile. The context must be in bitmap pixels (as Lightweight Charts gives it).
 * `part`: only the rows, or only the lines, to have the bars between them.
 */
export function drawProfile(ctx: CanvasRenderingContext2D, p: Profile, r: ProfileRect, s: ProfileStyle, part?: Part): void {
  if (part !== 'lines') drawRows(ctx, p, r, s);
  if (part === 'rows' || r.right <= r.left) return;
  const line = (price: number, to: number | undefined, l: LevelStyle): void => {
    const y = r.y(price);
    if (y >= -2 && y <= r.height + 2) drawLevel(ctx, r.left, Math.max(r.right, to ?? 0), y, l, r.hpr, r.vpr);
  };
  line(p.vah, r.vahTo, s.vah);
  line(p.val, r.valTo, s.val);
  line(p.poc, r.pocTo, s.poc);
}

function drawRows(ctx: CanvasRenderingContext2D, p: Profile, r: ProfileRect, s: ProfileStyle): void {
  const { hpr, vpr } = r;
  const width = (r.right - r.left) * (r.fill ?? 1);
  if (width <= 0 || p.max <= 0) return;
  const grow = r.side === 'left' ? 1 : -1;
  const base = r.side === 'left' ? r.left : r.right;
  if (s.background) {
    const top = r.y(p.vah);
    ctx.fillStyle = s.background;
    ctx.fillRect(r.left * hpr, top * vpr, (r.right - r.left) * hpr, (r.y(p.val) - top) * vpr);
  }
  const bar = (from: number, to: number, top: number, h: number): void => {
    const a = Math.round((base + grow * from) * hpr);
    const b = Math.round((base + grow * to) * hpr);
    if (a !== b) ctx.fillRect(Math.min(a, b), top, Math.abs(b - a), h);
  };
  const rowPx = Math.abs(r.y(p.low) - r.y(p.low + p.step)) * vpr;
  // Rows thinner than two pixels touch; taller ones leave a line between them.
  const gap = rowPx >= 3 ? Math.max(1, Math.round(vpr)) : 0;
  const scale = width / p.max;
  const texts: Array<[number, number]> = [];
  for (let i = 0; i < p.rows.length; i++) {
    const row = p.rows[i];
    const sum = row.up + row.down;
    if (sum <= 0) continue;
    const y0 = Math.round(r.y(row.high) * vpr);
    const y1 = Math.round(r.y(row.low) * vpr);
    const top = Math.min(y0, y1);
    if (Math.max(y0, y1) < 0 || top > r.height * vpr) continue;
    const h = Math.max(1, Math.abs(y1 - y0) - gap);
    const inside = i >= p.valRow && i <= p.vahRow;
    if (s.mode === 'total') {
      ctx.fillStyle = inside ? s.color : s.colorOut;
      bar(0, sum * scale, top, h);
    } else if (s.mode === 'updown') {
      ctx.fillStyle = inside ? s.up : s.upOut;
      bar(0, row.up * scale, top, h);
      ctx.fillStyle = inside ? s.down : s.downOut;
      bar(row.up * scale, sum * scale, top, h);
    } else {
      const d = row.up - row.down;
      ctx.fillStyle = d >= 0 ? (inside ? s.up : s.upOut) : inside ? s.down : s.downOut;
      bar(0, Math.abs(d) * scale, top, h);
    }
    if (s.numbers && h >= 9 * vpr) texts.push([i, top + h / 2]);
  }
  if (texts.length > 0 && width >= 36) {
    ctx.fillStyle = s.textColor;
    ctx.font = `${Math.round(Math.min(11, rowPx / vpr - 1) * vpr)}px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = r.side === 'left' ? 'left' : 'right';
    const x = (base + grow * 3) * hpr;
    for (const [i, y] of texts) {
      const { up, down } = p.rows[i];
      const text = s.mode === 'updown' ? `${compact(up)} × ${compact(down)}` : compact(s.mode === 'delta' ? up - down : up + down);
      ctx.fillText(text, x, y);
    }
  }
}

/** Steps through the point of control and value area as they developed. */
export function drawDeveloping(
  ctx: CanvasRenderingContext2D,
  points: readonly DevelopingPoint[],
  r: { x(time: number): number | null; right: number; y(price: number): number; hpr: number; vpr: number },
  s: { poc: LevelStyle; vah: LevelStyle; val: LevelStyle },
): void {
  for (const key of ['vah', 'val', 'poc'] as const) {
    const l = s[key];
    if (!l.show || points.length === 0) continue;
    ctx.strokeStyle = l.color;
    ctx.lineWidth = Math.max(1, Math.round(l.width * r.vpr));
    ctx.setLineDash(dashOf(l.style).map((d) => d * r.hpr));
    ctx.beginPath();
    let last: number | null = null;
    for (const p of points) {
      const x = r.x(p.time);
      if (x === null) continue;
      const y = r.y(p[key]) * r.vpr;
      if (last === null) ctx.moveTo(x * r.hpr, y);
      else if (y !== last) {
        ctx.lineTo(x * r.hpr, last);
        ctx.lineTo(x * r.hpr, y);
      }
      last = y;
    }
    if (last !== null) ctx.lineTo(r.right * r.hpr, last);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}
