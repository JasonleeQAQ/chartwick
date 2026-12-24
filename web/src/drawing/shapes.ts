import type { LineStyleName } from '../ui/options';
import { finite, mid, type Pt } from './geometry';
import type { Surface } from './render';

export interface Stroke {
  color: string;
  width: number;
  dash?: LineStyleName;
}

export type Cap = 'none' | 'arrow' | 'circle' | 'square';

interface Base {
  /** false: only seen, never hit */
  hit?: boolean;
  /** Name of the part, for the menu and for double clicks ('text', 'level:0.5') */
  part?: string;
}

/** Straight line, on request going on beyond its ends to the edge of the pane. */
export interface LineShape extends Base {
  k: 'line';
  a: Pt;
  b: Pt;
  extA?: boolean;
  extB?: boolean;
  stroke: Stroke;
  capA?: Cap;
  capB?: Cap;
}

/** Radii in pixels, `rot` in radians */
export interface Oval {
  c: Pt;
  rx: number;
  ry: number;
  rot: number;
}

/** Polyline or polygon; curves come as many short segments. */
export interface PolyShape extends Base {
  k: 'poly';
  pts: readonly Pt[];
  /** Set when `pts` are a whole ellipse: the canvas draws one in half the time of its points. */
  oval?: Oval;
  closed?: boolean;
  stroke?: Stroke;
  fill?: string;
  capA?: Cap;
  capB?: Cap;
}

export interface TextShape extends Base {
  k: 'text';
  x: number;
  y: number;
  text: string;
  size: number;
  color: string;
  bold?: boolean;
  italic?: boolean;
  /** Which point of the box lies at x, y */
  h?: 'left' | 'center' | 'right';
  v?: 'top' | 'middle' | 'bottom';
  /** Lines inside the box; follows `h` when missing */
  align?: 'left' | 'center' | 'right';
  bg?: string;
  border?: string;
  pad?: number;
  radius?: number;
  /** Radians, around x, y */
  angle?: number;
  /** Greatest width in pixels; longer lines break */
  wrap?: number;
  minWidth?: number;
}

/** Vector symbol on a square of `box` units, drawn `size` pixels large around x, y. */
export interface GlyphShape extends Base {
  k: 'glyph';
  x: number;
  y: number;
  size: number;
  box: number;
  paths: readonly string[];
  stroke?: Stroke;
  fill?: string;
  angle?: number;
}

/** A stored picture between two opposite corners. */
export interface ImageShape extends Base {
  k: 'image';
  a: Pt;
  b: Pt;
  /** Its id, see pictures.ts */
  image: string;
  opacity: number;
  /** Frame while it is loading or when it is gone */
  border: string;
}

/** Something that paints itself, for what would be hundreds of shapes. Only its box is known to others. */
export interface AreaShape extends Base {
  k: 'area';
  a: Pt;
  b: Pt;
  paint(g: Surface): void;
  /** Is this place in the box on what was painted? */
  inside(p: Pt): boolean;
}

export type Shape = LineShape | PolyShape | TextShape | GlyphShape | ImageShape | AreaShape;

export const line = (a: Pt, b: Pt, stroke: Stroke, more: Partial<LineShape> = {}): LineShape => ({ k: 'line', a, b, stroke, ...more });
export const poly = (pts: readonly Pt[], more: Partial<PolyShape>): PolyShape => ({ k: 'poly', pts, ...more });
export const rect = (a: Pt, b: Pt, more: Partial<PolyShape>): PolyShape =>
  poly([a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }], { closed: true, ...more });
export const text = (x: number, y: number, s: string, size: number, color: string, more: Partial<TextShape> = {}): TextShape => ({
  k: 'text',
  x,
  y,
  text: s,
  size,
  color,
  ...more,
});

/** Words where a figure would be, in sight also when the drawing begins far to the left, and below the legend with its buttons. */
export const unknown = (words: string, at: Pt, look: { fontSize: number; color: string }, pane: { h: number }): TextShape =>
  text(Math.max(8, at.x), Number.isFinite(at.y) ? Math.min(pane.h - 20, Math.max(100, at.y)) : pane.h / 2, words, look.fontSize, look.color, { h: 'left', v: 'bottom', part: 'note' });

/** Shapes with coordinates that do not exist (a price without a place on a log scale) are dropped. */
export function drawable(s: Shape): boolean {
  if (s.k === 'line' || s.k === 'image' || s.k === 'area') return finite(s.a) && finite(s.b);
  if (s.k === 'poly') return s.pts.length > 0 && s.pts.every(finite);
  return finite(s) && s.size > 0;
}

// --- Text layout, shared by drawing, hit tests and the editor -------------------

export type Measure = (text: string, font: string) => number;

export const FONT_FAMILY =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif";
export const fontOf = (s: { size: number; bold?: boolean; italic?: boolean }): string =>
  `${s.italic ? 'italic ' : ''}${s.bold ? '600 ' : ''}${s.size}px ${FONT_FAMILY}`;
export const lineHeight = (size: number): number => Math.round(size * 1.3);

export interface TextBox {
  /** Unrotated box; `angle` turns it around the shape's x, y */
  x: number;
  y: number;
  w: number;
  h: number;
  lines: string[];
}

function breakLine(s: string, max: number, font: string, measure: Measure): string[] {
  if (measure(s, font) <= max) return [s];
  const out: string[] = [];
  let cur = '';
  // Break after spaces; words that are too long, and Chinese, between any two characters.
  for (const word of s.match(/\s+|[^\s\u2e80-\uffef]+|[\u2e80-\uffef]/gu) ?? []) {
    if (measure(cur + word, font) <= max) {
      cur += word;
      continue;
    }
    if (cur.trim()) out.push(cur.trimEnd());
    cur = word.trim() ? word : '';
    while (cur && measure(cur, font) > max) {
      let n = cur.length - 1;
      while (n > 1 && measure(cur.slice(0, n), font) > max) n--;
      out.push(cur.slice(0, Math.max(1, n)));
      cur = cur.slice(Math.max(1, n));
    }
  }
  if (cur.trim()) out.push(cur);
  return out.length > 0 ? out : [''];
}

const boxes = new WeakMap<TextShape, TextBox>();

export function layoutText(s: TextShape, measure: Measure): TextBox {
  const known = boxes.get(s);
  if (known) return known;
  const font = fontOf(s);
  const pad = s.pad ?? 0;
  const raw = s.text.split('\n');
  const lines = s.wrap ? raw.flatMap((l) => breakLine(l, Math.max(s.size, s.wrap as number), font, measure)) : raw;
  let w = 0;
  for (const l of lines) w = Math.max(w, measure(l, font));
  w = Math.max(w + 2 * pad, s.minWidth ?? 0);
  const h = lines.length * lineHeight(s.size) + 2 * pad;
  const x = s.h === 'center' ? s.x - w / 2 : s.h === 'right' ? s.x - w : s.x;
  const y = s.v === 'middle' ? s.y - h / 2 : s.v === 'bottom' ? s.y - h : s.y;
  const box = { x, y, w, h, lines };
  boxes.set(s, box);
  return box;
}

/** What a drawing says of the place under the pointer: beside it, or above or below it where neither side has room, as on a phone. */
export function beside(at: Pt, value: string, bg: string, view: { w: number; measure: Measure }): TextShape {
  const below = at.y < 80;
  const s = text(at.x + 14, at.y + (below ? 14 : -14), value, 12, '#ffffff', { h: 'left', v: below ? 'top' : 'bottom', align: 'left', bg, pad: 6, radius: 4, hit: false });
  const { w } = layoutText(s, view.measure);
  if (s.x + w <= view.w) return s;
  return { ...s, x: at.x - 14 - w >= 0 ? at.x - 14 - w : Math.max(4, Math.min(at.x - w / 2, view.w - w - 4)) };
}

/** The label moved sideways so that it is readable as long as its drawing, from x0 to x1, is in the pane. */
export function inPane(s: TextShape, x0: number, x1: number, view: { w: number; measure: Measure }): TextShape {
  const box = layoutText(s, view.measure);
  if (Math.max(x0, x1) < 0 || Math.min(x0, x1) > view.w || box.w > view.w) return s;
  const dx = Math.max(4 - box.x, 0) || Math.min(view.w - 4 - box.x - box.w, 0);
  return dx === 0 ? s : { ...s, x: s.x + dx };
}

/** Angle for writing along a–b so that it is never upside down. */
export function readable(a: Pt, b: Pt): number {
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  return ang > Math.PI / 2 ? ang - Math.PI : ang <= -Math.PI / 2 ? ang + Math.PI : ang;
}

/** Text along a line: at its start, middle or end, above, on or below it. */
export function lineText(
  a: Pt,
  b: Pt,
  s: string,
  o: { size: number; color: string; bold?: boolean; italic?: boolean; h: string; v: string; bg?: string },
): TextShape {
  const [l, r] = a.x <= b.x ? [a, b] : [b, a];
  const at = o.h === 'left' ? l : o.h === 'right' ? r : mid(l, r);
  return text(at.x, at.y, s, o.size, o.color, {
    bold: o.bold,
    italic: o.italic,
    h: o.h === 'left' ? 'left' : o.h === 'right' ? 'right' : 'center',
    v: o.v === 'top' ? 'bottom' : o.v === 'bottom' ? 'top' : 'middle',
    angle: readable(l, r),
    pad: 4,
    part: 'text',
    bg: o.bg,
  });
}
