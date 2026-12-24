import type { TileChart, TilePlot } from '../../../net/types';
import { withAlpha } from '../../../ui/color';
import { niceTicks } from '../../strategy/format';
import { baseOf, labelsAt, type Range, type Span } from './scale';

export interface Frame {
  width: number;
  height: number;
  /** Of the numbers at the right and the line of labels below */
  axis: number;
  foot: number;
}

export interface Look {
  font: string;
  text: string;
  grid: string;
  strong: string;
}

export interface Scales {
  x(position: number): number;
  y(v: number): number;
}

const TOP = 6;

export function scalesOf(f: Frame, s: Span, r: Range): Scales {
  const w = f.width - f.axis;
  const tall = f.height - f.foot - TOP;
  return { x: (i) => ((i - s.from) / (s.to - s.from)) * w, y: (v) => TOP + ((r.hi - v) / (r.hi - r.lo)) * tall };
}

/** The numbers beside the axis: as many as fit, and none twice where the decimals do not tell them apart */
export function ticksOf(r: Range, height: number, text: (v: number) => string): Array<{ v: number; text: string }> {
  const out: Array<{ v: number; text: string }> = [];
  for (const v of niceTicks(r.lo, r.hi, Math.max(1, Math.floor(height / 36)))) {
    const label = text(v);
    if (out.at(-1)?.text !== label) out.push({ v, text: label });
  }
  return out;
}

/** A chart of a tile: its grid, its axes and its plots. */
export function paintChart(g: CanvasRenderingContext2D, c: TileChart, f: Frame, span: Span, range: Range, look: Look, say: { x(i: number): string; y(v: number): string }): void {
  const at = scalesOf(f, span, range);
  const [w, bottom] = [f.width - f.axis, f.height - f.foot];
  g.clearRect(0, 0, f.width, f.height);
  g.font = look.font;
  g.textBaseline = 'middle';
  g.lineWidth = 1;
  g.textAlign = 'left';
  for (const { v, text } of ticksOf(range, bottom, say.y)) {
    const y = Math.round(at.y(v)) + 0.5;
    line(g, look.grid, 0, y, w, y);
    if (y < 8 || y > bottom - 2) continue;
    g.fillStyle = look.text;
    g.fillText(text, w + 6, y);
  }
  g.textAlign = 'center';
  const wide = Math.max(24, ...[0, c.x.length - 1].map((i) => (i >= 0 ? g.measureText(say.x(i)).width : 0)));
  let free = 0;
  for (const i of labelsAt(span, c.x.length, ((wide + 18) / w) * (span.to - span.from))) {
    const text = say.x(i);
    const half = g.measureText(text).width / 2;
    const x = Math.round(at.x(i)) + 0.5;
    if (x > w) continue;
    line(g, look.grid, x, 0, x, bottom);
    if (x - half < free || x + half > f.width) continue;
    g.fillStyle = look.text;
    g.fillText(text, x, bottom + f.foot / 2 + 1);
    free = x + half + 8;
  }
  line(g, look.strong, 0, bottom + 0.5, f.width, bottom + 0.5);
  line(g, look.strong, w + 0.5, 0, w + 0.5, bottom);
  g.save();
  g.beginPath();
  g.rect(0, 0, w, bottom);
  g.clip();
  for (const p of c.plots) plot(g, p, at, span, bottom, w / (span.to - span.from));
  g.restore();
}

function line(g: CanvasRenderingContext2D, color: string, x1: number, y1: number, x2: number, y2: number): void {
  g.strokeStyle = color;
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x2, y2);
  g.stroke();
}

function plot(g: CanvasRenderingContext2D, p: TilePlot, at: Scales, s: Span, bottom: number, pitch: number): void {
  const [from, to] = [Math.max(0, Math.floor(s.from)), Math.min(p.y.length - 1, Math.ceil(s.to))];
  const color = (i: number): string => p.colors?.[i] ?? p.color ?? 'transparent';
  if (p.style === 'columns') {
    const base = at.y(baseOf(p) ?? 0);
    const wide = Math.max(1, pitch > 4 ? Math.floor(pitch * 0.8) : pitch);
    for (let i = from; i <= to; i++) {
      const v = p.y[i];
      if (typeof v !== 'number') continue;
      const y = at.y(v);
      g.fillStyle = color(i);
      g.fillRect(at.x(i) - wide / 2, Math.min(y, base), wide, Math.max(1, Math.abs(y - base)));
    }
    return;
  }
  const base = baseOf(p);
  // Runs without a gap, cut where the color changes: a piece has the color of the value it leads to.
  for (let i = from; i <= to; i++) {
    if (typeof p.y[i] !== 'number') continue;
    let end = i;
    while (end < to && typeof p.y[end + 1] === 'number') end++;
    if (p.style === 'area') area(g, p, at, i, end, base === null ? bottom : at.y(base), color);
    stroke(g, p, at, i, end, color);
    i = end;
  }
}

const DASH = { dashed: [6, 5], dotted: [1, 3] };

function stroke(g: CanvasRenderingContext2D, p: TilePlot, at: Scales, from: number, to: number, color: (i: number) => string): void {
  g.lineWidth = p.width;
  g.lineJoin = 'round';
  g.lineCap = 'butt';
  if (from === to) { // a value between two gaps has nothing to be joined with
    g.fillStyle = color(from);
    g.beginPath();
    g.arc(at.x(from), at.y(p.y[from] as number), Math.max(2, p.width), 0, Math.PI * 2);
    g.fill();
    return;
  }
  g.setLineDash(p.lineStyle ? DASH[p.lineStyle].map((d) => d * Math.max(1, p.width)) : []);
  for (let i = from; i < to; ) {
    const c = color(i + 1);
    g.strokeStyle = c;
    g.beginPath();
    g.moveTo(at.x(i), at.y(p.y[i] as number));
    do {
      i++;
      if (p.style === 'step') g.lineTo(at.x(i), at.y(p.y[i - 1] as number));
      g.lineTo(at.x(i), at.y(p.y[i] as number));
    } while (i < to && color(i + 1) === c);
    g.stroke();
  }
  g.setLineDash([]);
}

function area(g: CanvasRenderingContext2D, p: TilePlot, at: Scales, from: number, to: number, base: number, color: (i: number) => string): void {
  for (let i = from; i < to; ) {
    const c = color(i + 1);
    g.fillStyle = faint(c);
    g.beginPath();
    g.moveTo(at.x(i), base);
    g.lineTo(at.x(i), at.y(p.y[i] as number));
    do g.lineTo(at.x(++i), at.y(p.y[i] as number));
    while (i < to && color(i + 1) === c);
    g.lineTo(at.x(i), base);
    g.closePath();
    g.fill();
  }
}

const faint = (c: string): string => (c === 'transparent' ? c : withAlpha(c, 0.25));
