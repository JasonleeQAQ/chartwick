import type { ColorRuns, FillResult, IndicatorRunResult } from '../../net/types';
import { sourceIndex } from '../data';
import type { Place, Scope } from './place';

/** The space between two plots or two levels, in one colour, one by bar, or a gradient. */
export function drawFill(s: Scope, p: Place, res: IndicatorRunResult, fill: FillResult): void {
  if (fill.levels) drawBand(s, p, res, fill);
  else if (fill.gradient) drawGradient(s, p, res, fill);
  else drawArea(s, p, res, fill);
}

/** Between two hlines, as the 70 and 30 of an RSI. */
function drawBand(s: Scope, p: Place, res: IndicatorRunResult, fill: FillResult): void {
  const level = (i: number): number | null => {
    const h = res.hlines?.find((x) => x.index === i);
    return h ? p.priceToY(h.price) : null;
  };
  const a = level(fill.a);
  const b = level(fill.b);
  if (a === null || b === null) return;
  const { ctx, vpr } = s;
  const top = Math.min(a, b) * vpr;
  const height = Math.max(Math.abs(a - b) * vpr, 1);
  if (fill.gradient) {
    const g = gradientAt(s, p, fill, res.t.length - 1, Math.max(a, b), Math.min(a, b));
    if (!g) return;
    ctx.fillStyle = toStyle(s, g);
    ctx.fillRect(0, top, s.width, height);
    return;
  }
  if (!fill.colors) {
    if (!fill.color) return;
    ctx.fillStyle = fill.color;
    ctx.fillRect(0, top, s.width, height);
    return;
  }
  for (let i = p.from; i < Math.min(res.t.length, p.to); i++) {
    const color = fill.colors[i];
    const x = color ? p.timeToX(res.t[i]) : null;
    if (!color || x === null) continue;
    ctx.fillStyle = color;
    ctx.fillRect(Math.round((x - p.spacing / 2) * s.hpr), top, Math.ceil(p.spacing * s.hpr), height);
  }
}

interface Gradient {
  y0: number;
  y1: number;
  top: string;
  bottom: string;
}

/** The gradient of bar i in device pixels, null where it has no colour. */
function gradientAt(s: Scope, p: Place, f: FillResult, i: number, lowY: number, highY: number): Gradient | null {
  const top = (f.topColors ? f.topColors[i] : f.topColor) || '';
  const bottom = (f.bottomColors ? f.bottomColors[i] : f.bottomColor) || '';
  if (!top && !bottom) return null;
  const y = (v: number | null | undefined, or: number): number => (typeof v === 'number' ? (p.priceToY(v) ?? or) : or) * s.vpr;
  return { y0: y(f.topValues?.[i], highY), y1: y(f.bottomValues?.[i], lowY), top, bottom };
}

/** Asked for each bar in view, thousands in a frame. */
const sameLook = (a: Gradient, b: Gradient): boolean => a.y0 === b.y0 && a.y1 === b.y1 && a.top === b.top && a.bottom === b.bottom;

function toStyle(s: Scope, g: Gradient): CanvasGradient {
  const paint = s.ctx.createLinearGradient(0, g.y0, 0, g.y1);
  paint.addColorStop(0, g.top || 'rgba(0,0,0,0)');
  paint.addColorStop(1, g.bottom || 'rgba(0,0,0,0)');
  return paint;
}

/** Both edges at bar i, or null where one is missing. */
function edges(p: Place, res: IndicatorRunResult, f: FillResult): (i: number) => Edge | null {
  const a = res.plots.find((x) => x.index === f.a);
  const b = res.plots.find((x) => x.index === f.b);
  return (i) => {
    const va = a?.values[i - (a.offset ?? 0)];
    const vb = b?.values[i - (b.offset ?? 0)];
    if (typeof va !== 'number' || typeof vb !== 'number') return null;
    const x = p.timeToX(res.t[i]);
    const ya = p.priceToY(va);
    const yb = p.priceToY(vb);
    return x === null || ya === null || yb === null ? null : [x, ya, yb];
  };
}

type Edge = [x: number, ya: number, yb: number];

/** Fills the shape between both edges. */
function fillRun({ ctx, hpr, vpr }: Scope, run: readonly Edge[]): void {
  ctx.beginPath();
  run.forEach(([x, y], k) => (k ? ctx.lineTo(x * hpr, y * vpr) : ctx.moveTo(x * hpr, y * vpr)));
  for (let k = run.length - 1; k >= 0; k--) ctx.lineTo(run[k][0] * hpr, run[k][2] * vpr);
  ctx.closePath();
  ctx.fill();
}

/** Bars in a row with the same gradient are one shape: with thousands of bars in view one for each would take most of the frame. */
function drawGradient(s: Scope, p: Place, res: IndicatorRunResult, f: FillResult): void {
  const at = edges(p, res, f);
  let run: Edge[] = [];
  let look: Gradient | null = null;
  const flush = (): void => {
    if (look && run.length > 1) {
      s.ctx.fillStyle = toStyle(s, look);
      fillRun(s, run);
    }
    run = [];
    look = null;
  };
  let was = at(Math.max(0, p.from - 1));
  for (let i = Math.max(1, p.from); i < Math.min(res.t.length, p.to); i++) {
    const now = at(i);
    const g: Gradient | null = was && now ? gradientAt(s, p, f, i, Math.max(now[1], now[2]), Math.min(now[1], now[2])) : null;
    if (!was || !now || !g) flush();
    else {
      if (!look || !sameLook(look, g)) {
        flush();
        look = g;
        run.push(was);
      }
      run.push(now);
    }
    was = now;
  }
  flush();
}

function drawArea(s: Scope, p: Place, res: IndicatorRunResult, f: FillResult): void {
  if (!f.color && !f.colors) return;
  const at = edges(p, res, f);
  let run: Edge[] = [];
  let color = '';
  const flush = (): void => {
    if (run.length > 1 && color) {
      s.ctx.fillStyle = color;
      fillRun(s, run);
    }
    run = [];
  };
  for (let i = Math.max(0, p.from); i < Math.min(res.t.length, p.to); i++) {
    const c = (f.colors ? f.colors[i] : f.color) ?? '';
    const now = c ? at(i) : null;
    if (!now) {
      flush();
      continue;
    }
    if (run.length > 0 && c !== color) {
      const last = run[run.length - 1];
      flush();
      run.push(last);
    }
    color = c;
    run.push(now);
  }
  flush();
}

/** bgcolor(): stripes over the whole height. */
export function drawBackground(s: Scope, p: Place, res: IndicatorRunResult, bg: ColorRuns): void {
  const first = res.t[Math.max(0, p.from)] ?? 0;
  const last = res.t[Math.min(res.t.length, p.to) - 1] ?? 0;
  const half = p.spacing / 2;
  let i = sourceRun(bg, first);
  for (; i < bg.runs.length && bg.runs[i].t1 <= last; i++) {
    const r = bg.runs[i];
    const x1 = p.timeToX(Math.max(r.t1, first));
    const x2 = p.timeToX(Math.min(r.t2, last));
    if (x1 === null || x2 === null) continue;
    const left = Math.round((x1 - half) * s.hpr);
    s.ctx.fillStyle = r.c;
    s.ctx.fillRect(left, 0, Math.max(1, Math.round((x2 + half) * s.hpr) - left), s.height);
  }
}

const starts = new WeakMap<ColorRuns['runs'], number[]>();

/** The first run that reaches to t. */
function sourceRun(bg: ColorRuns, t: number): number {
  let ends = starts.get(bg.runs);
  if (!ends) starts.set(bg.runs, (ends = bg.runs.map((r) => r.t2)));
  return sourceIndex(ends, t - 1) + 1;
}
