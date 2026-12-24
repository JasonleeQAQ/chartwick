import { withAlpha } from '../../ui/color';
import { FONT } from '../theme';
import { drawLevel, type LevelStyle, type Part, type ProfileRect } from './draw';
import { blockLetter, type Tpo } from './tpo';

export interface TpoStyle {
  /** 'auto': letters when they fit */
  show: 'auto' | 'letters' | 'blocks';
  color: string;
  colorOut: string;
  single: string;
  /** Empty: not marked */
  balance: string;
  /** One colour per time block instead of `color`, from the first to the last */
  gradient: boolean;
  gradientFrom: string;
  gradientTo: string;
  singles: boolean;
  poc: LevelStyle;
  vah: LevelStyle;
  val: LevelStyle;
  /** Marks for the opening and closing price */
  openClose: boolean;
}

/** Colours of the sessions a profile is made of, which go before those of the style. */
export interface TpoPaint {
  /** Of the whole profile */
  color?: string;
  /** Of each block */
  blocks?: readonly string[];
  /** Written above it */
  name?: string;
}

const OUTSIDE = 0.55;

const mix = (a: number[], b: number[], t: number): string =>
  `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`;
const rgb = (hex: string): number[] => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  return m ? m.slice(1).map((x) => parseInt(x, 16)) : [128, 128, 128];
};

/** Width of one block, so that the longest row fits. */
export const cellWidth = (width: number, columns: number): number => Math.min(14, width / Math.max(1, columns));

/**
 * Draws a market profile. `split`: every block in its own column in the order of time, instead
 * of pushed together.
 */
export function drawTpo(ctx: CanvasRenderingContext2D, p: Tpo, r: ProfileRect, s: TpoStyle, split: boolean, part?: Part, paint: TpoPaint = {}): void {
  if (part !== 'lines') drawBlocks(ctx, p, r, s, split, paint);
  if (part === 'rows') return;
  // The line of the fullest row goes on where its letters end, not through them.
  const { cell, readable } = metrics(p, r, s, split);
  const pocFrom = readable ? r.left + (split ? (p.rows[p.pocRow].blocks.at(-1) ?? 0) + 1 : p.max) * cell + 2 : r.left;
  const line = (price: number, x: number | undefined, l: LevelStyle, from = r.left): void =>
    drawLevel(ctx, from, Math.max(r.right, x ?? 0), r.y(price), l, r.hpr, r.vpr);
  line(p.vah, r.vahTo, s.vah);
  line(p.val, r.valTo, s.val);
  line(p.poc, r.pocTo, s.poc, pocFrom);
}

function metrics(p: Tpo, r: ProfileRect, s: TpoStyle, split: boolean): { cell: number; rowPx: number; font: number; readable: boolean } {
  const cell = split ? (r.right - r.left) / p.blocks : cellWidth(r.right - r.left, p.max);
  const rowPx = Math.abs(r.y(p.low) - r.y(p.low + p.step));
  const letters = s.show === 'letters' || (s.show === 'auto' && cell >= 7 && rowPx >= 8);
  const font = Math.min(13, rowPx, cell * 1.5);
  return { cell, rowPx, font, readable: letters && font >= 4 };
}

function drawBlocks(ctx: CanvasRenderingContext2D, p: Tpo, r: ProfileRect, s: TpoStyle, split: boolean, paint: TpoPaint): void {
  const { hpr, vpr } = r;
  const { cell, rowPx, font, readable } = metrics(p, r, s, split);
  if (cell <= 0) return;
  const from = rgb(s.gradientFrom);
  const to = rgb(s.gradientTo);
  if (readable) {
    ctx.font = `${Math.round(font * vpr)}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
  }
  const gap = rowPx >= 3 && cell >= 3 ? 1 : 0;
  const inside = paint.color ?? s.color;
  const outside = paint.color ? withAlpha(paint.color, OUTSIDE) : s.colorOut;
  const faint = paint.blocks?.map((c) => withAlpha(c, OUTSIDE));
  // Blocks that touch, in one colour, are one bar.
  const whole = !readable && !split && gap === 0 && !s.gradient && !paint.blocks;
  for (let i = 0; i < p.rows.length; i++) {
    const row = p.rows[i];
    const top = r.y(row.high);
    const bottom = r.y(row.low);
    if (Math.max(top, bottom) < 0 || Math.min(top, bottom) > r.height) continue;
    const area = i >= p.valRow && i <= p.vahRow;
    const marked = readable && s.poc.show && i === p.pocRow ? s.poc.color : s.singles && row.single ? s.single : '';
    const plain = marked || (area ? inside : outside);
    const y = Math.round(Math.min(top, bottom) * vpr);
    const h = Math.max(1, Math.round(Math.abs(bottom - top) * vpr) - gap);
    if (whole) {
      const a = Math.round(r.left * hpr);
      ctx.fillStyle = plain;
      ctx.fillRect(a, y, Math.max(1, Math.round((r.left + row.blocks.length * cell) * hpr) - a), h);
      continue;
    }
    const own = area ? paint.blocks : faint;
    row.blocks.forEach((n, k) => {
      const x = r.left + (split ? n : k) * cell;
      ctx.fillStyle = s.gradient && !(s.singles && row.single) ? mix(from, to, p.blocks > 1 ? n / (p.blocks - 1) : 0) : marked || (own?.[n] ?? plain);
      if (readable) ctx.fillText(blockLetter(n), (x + cell / 2) * hpr, y + h / 2);
      else {
        const a = Math.round(x * hpr);
        ctx.fillRect(a, y, Math.max(1, Math.round((x + cell) * hpr) - a - gap), h);
      }
    });
  }
  if (paint.name && r.right - r.left >= 24) {
    ctx.font = `600 ${Math.round(11 * vpr)}px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = inside;
    if (ctx.measureText(paint.name).width <= (r.right - r.left) * hpr) ctx.fillText(paint.name, r.left * hpr, (r.y(p.high) - 3) * vpr);
  }
  if (s.balance) {
    const x = Math.round((r.left - 3) * hpr);
    const y = r.y(p.balance.high) * vpr;
    ctx.fillStyle = s.balance;
    ctx.fillRect(x, y, Math.max(2, Math.round(2 * hpr)), Math.max(1, r.y(p.balance.low) * vpr - y));
  }
  if (s.openClose) {
    ctx.fillStyle = s.poc.color;
    const mark = (price: number, x: number, dir: 1 | -1): void => {
      const y = r.y(price) * vpr;
      ctx.beginPath();
      ctx.moveTo(x * hpr, y - 4 * vpr);
      ctx.lineTo((x + 6 * dir) * hpr, y);
      ctx.lineTo(x * hpr, y + 4 * vpr);
      ctx.fill();
    };
    mark(p.open, r.left - 10, 1);
    mark(p.close, r.left + (split ? p.blocks * cell : p.rows[rowAt(p, p.close)].blocks.length * cell) + 8, -1);
  }
}

export const rowAt = (p: { low: number; step: number; rows: readonly unknown[] }, price: number): number =>
  Math.max(0, Math.min(p.rows.length - 1, Math.floor((price - p.low) / p.step + 1e-9)));
