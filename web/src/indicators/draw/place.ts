import { FONT } from '../../chart/theme';
import type { Bar, IndicatorRunResult, TextLook } from '../../net/types';

/** Where things are on the pane, in CSS pixels. */
export interface Place {
  /** x of the source bar at t, moved by dx bars */
  timeToX(t: number, dx?: number): number | null;
  priceToY(price: number): number | null;
  barByTime(t: number): Bar | undefined;
  /** Range of indices of the result's times that can be seen, with one bar of margin */
  from: number;
  to: number;
  /** Pixels from bar to bar */
  spacing: number;
  /** Can something from one source time to another be seen? Quicker than its places, so asked first of each of hundreds. */
  inSight(t1: number, t2: number): boolean;
}

/** The canvas: pixel ratios, and its size in its own pixels. */
export interface Scope {
  ctx: CanvasRenderingContext2D;
  hpr: number;
  vpr: number;
  width: number;
  height: number;
}

/** A painter of one kind of thing. */
export type Paint = (s: Scope, p: Place, res: IndicatorRunResult) => void;

/** Something to point at, with its tooltip ('' for none). */
export interface TipArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
  text: string;
}

const MONO = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace";

export function fontOf(px: number, look: TextLook = {}, weight = 400): string {
  const w = look.bold ? 700 : weight;
  return `${look.italic ? 'italic ' : ''}${w} ${Math.max(1, Math.round(px))}px ${look.mono ? MONO : FONT}`;
}

/** Text size in CSS pixels: a name, or points. */
export function sizeToPx(size: string | undefined, auto = 11): number {
  switch (size) {
    case 'tiny':
      return 9;
    case 'small':
      return 10.5;
    case 'normal':
      return 13;
    case 'large':
      return 18;
    case 'huge':
      return 28;
  }
  const points = Number(size);
  return Number.isFinite(points) && points > 0 ? Math.min(points * 1.33, 200) : auto;
}

const widths = new Map<string, number>();

/** Measuring is slow, and the same texts are drawn in every frame. */
export function textWidth(ctx: CanvasRenderingContext2D, font: string, text: string): number {
  const key = `${font}\n${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    if (widths.size > 4000) widths.clear();
    ctx.font = font;
    w = ctx.measureText(text).width;
    widths.set(key, w);
  }
  return w;
}

/** Breaks text into lines no wider than `room`; a word that is wider is cut. */
export function wrapText(text: string, room: number, width: (s: string) => number): string[] {
  const out: string[] = [];
  for (const part of text.split('\n')) {
    let line = '';
    for (const word of part.split(/(?<=\s)/)) {
      if (line && width((line + word).trimEnd()) > room) {
        out.push(line.trimEnd());
        line = '';
      }
      line += word;
      while (line.length > 1 && width(line.trimEnd()) > room) {
        let n = line.length - 1;
        while (n > 1 && width(line.slice(0, n)) > room) n--;
        out.push(line.slice(0, n));
        line = line.slice(n);
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

export function setStrokeDash(ctx: CanvasRenderingContext2D, style: string | undefined, ratio: number, width = 1): void {
  const u = Math.max(1, width);
  if (style === 'dashed') ctx.setLineDash([5 * u * ratio, 4 * u * ratio]);
  else if (style === 'dotted') ctx.setLineDash([1.5 * u * ratio, 2.5 * u * ratio]);
  else ctx.setLineDash([]);
}

