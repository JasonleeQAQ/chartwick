import type { IndicatorRunResult, PlotResult } from '../../net/types';
import { drawMark } from './marks';
import { setStrokeDash, type Place, type Scope } from './place';

/**
 * Lines and marks are painted here and not by a line series: a script gives
 * the colour of the way *to* a bar, gaps are to stay open, and lines have dashes.
 * Only columns are the chart library's.
 */
export const paintedPlot = (p: PlotResult): boolean => p.style !== 'columns';

export interface Point {
  x: number;
  y: number;
  /** null: here is a value, but no colour */
  color: string | null;
}

/** Points from the last value before the screen to the first after it; null is a gap. */
function points(p: Place, res: IndicatorRunResult, plot: PlotResult): Array<Point | null> {
  const off = plot.offset ?? 0;
  const { t } = res;
  const at = (i: number): Point | null => {
    const v = plot.values[i - off];
    if (typeof v !== 'number') return null;
    const x = i < t.length ? p.timeToX(t[i]) : p.timeToX(t[t.length - 1], i - t.length + 1);
    const y = p.priceToY(v);
    return x === null || y === null ? null : { x, y, color: (plot.colors ? plot.colors[i - off] : plot.color) || null };
  };
  const end = t.length + Math.max(off, 0);
  const to = Math.min(end, p.to >= t.length ? end : p.to);
  const out: Array<Point | null> = [];
  for (let i = p.from - 1; i >= 0; i--) {
    const q = at(i);
    if (q) {
      out.push(q);
      break;
    }
    out[0] = null;
  }
  for (let i = p.from; i < to; i++) out.push(at(i));
  for (let i = to; i < end; i++) {
    const q = at(i);
    out.push(q);
    if (q) break;
  }
  return out;
}

export interface Segment {
  color: string;
  pts: Array<[number, number]>;
}

/** The line as pieces of one colour each. `broken`: missing values leave a gap; `steps`: along the bars, then up or down. */
export function segments(list: ReadonlyArray<Point | null>, broken: boolean, steps: boolean): Segment[] {
  const out: Segment[] = [];
  let last: Point | null = null;
  let now: Segment | null = null;
  for (const q of list) {
    if (!q) {
      if (broken) last = now = null;
      continue;
    }
    if (last && q.color) {
      if (!now || now.color !== q.color) out.push((now = { color: q.color, pts: [[last.x, last.y]] }));
      if (steps) now.pts.push([q.x, last.y]);
      now.pts.push([q.x, q.y]);
    } else now = null;
    last = q;
  }
  return out;
}

const BROKEN = new Set(['linebr', 'stepbr', 'areabr']);

export function drawPlot(s: Scope, p: Place, res: IndicatorRunResult, plot: PlotResult): void {
  const { ctx, hpr, vpr } = s;
  const list = points(p, res, plot);
  const dots = plot.style === 'circles' || plot.style === 'cross';
  if (plot.style === 'histogram') return drawSticks(s, p, plot, list);
  const area = plot.style === 'area' || plot.style === 'areabr';
  if (!dots || plot.join) {
    const parts = segments(list, BROKEN.has(plot.style), plot.style.startsWith('step'));
    if (area) {
      const base = p.priceToY(plot.histbase ?? 0);
      const y0 = Math.max(0, Math.min(base === null ? s.height : base * vpr, s.height));
      for (const g of parts) {
        ctx.fillStyle = g.color;
        trace(s, g.pts);
        ctx.lineTo(g.pts[g.pts.length - 1][0] * hpr, y0);
        ctx.lineTo(g.pts[0][0] * hpr, y0);
        ctx.fill();
      }
    }
    ctx.lineWidth = Math.max(1, (dots ? 1 : plot.width) * hpr);
    ctx.lineJoin = 'round';
    ctx.lineCap = plot.lineStyle && plot.lineStyle !== 'solid' ? 'butt' : 'round';
    setStrokeDash(ctx, plot.lineStyle, hpr, plot.width);
    for (const g of parts) {
      ctx.strokeStyle = g.color;
      trace(s, g.pts);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  if (plot.style === 'stepdiamond') {
    list.forEach((q, i) => {
      const was = list[i - 1];
      if (q?.color && was && was.y !== q.y) drawMark(s, 'diamond', q.x * hpr, q.y * vpr, (plot.width + 2) * hpr, q.color);
    });
  }
  if (dots) {
    const r = (plot.style === 'cross' ? plot.width + 2 : plot.width * 0.75 + 0.75) * hpr;
    for (const q of list) if (q?.color) drawMark(s, plot.style === 'cross' ? 'cross' : 'circle', q.x * hpr, q.y * vpr, r, q.color);
  }
}

function trace(s: Scope, pts: ReadonlyArray<[number, number]>): void {
  s.ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? s.ctx.lineTo(x * s.hpr, y * s.vpr) : s.ctx.moveTo(x * s.hpr, y * s.vpr)));
}

function drawSticks(s: Scope, p: Place, plot: PlotResult, list: ReadonlyArray<Point | null>): void {
  const base = p.priceToY(plot.histbase ?? 0);
  if (base === null) return;
  const { ctx, hpr, vpr } = s;
  const w = Math.max(1, Math.round(plot.width * hpr));
  const zero = Math.round(Math.max(-1, Math.min(base * vpr, s.height + 1)));
  for (const q of list) {
    if (!q?.color) continue;
    const top = Math.round(q.y * vpr);
    ctx.fillStyle = q.color;
    ctx.fillRect(Math.round(q.x * hpr - w / 2), Math.min(top, zero), w, Math.max(1, Math.abs(top - zero)));
  }
}
