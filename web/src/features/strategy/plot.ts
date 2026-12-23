import { h, setText } from '../../ui/dom';
import { compact, niceTicks } from './format';

/** A curve or bars over positions 0 … n-1. Colours are names of tokens in strategy.css. */
export interface PlotSeries {
  label: string;
  color: string;
  kind: 'line' | 'bars';
  y: ReadonlyArray<number | null>;
  /** Positions of the values; 0, 1, 2 … when missing */
  x?: readonly number[];
  /** Colour of bars below zero */
  negative?: string;
  /** Fill between the line and zero */
  fill?: string;
  /** Bars on the same positions side by side: which of how many */
  slot?: [number, number];
  /** A dot at each value of a line */
  dots?: boolean;
  /** Lengths of the strokes and the gaps of a line */
  dash?: readonly number[];
}

export interface PlotPane {
  /** Its part of the height */
  share: number;
  title?: string;
  series: PlotSeries[];
  format?(v: number): string;
  /** Where the axis has its lines, for a scale that is not even */
  ticks?(lo: number, hi: number, most: number): number[];
  /** The axis always has the zero in it */
  zero?: boolean;
  /** A line across, for instance the capital the test began with */
  level?: number;
}

export interface TipRow {
  label: string;
  value: string;
  color?: string;
  tone?: string;
}

export interface PlotData {
  n: number;
  panes: PlotPane[];
  /** Text below the axis at a position; '' for none */
  label(i: number): string;
  tip(i: number): { title: string; rows: TipRow[] };
  bands?: Array<{ from: number; to: number; color: string }>;
  marks?: Array<{ x: number; label: string }>;
  /** Every position has a label if there is room: a few categories, not a time axis */
  categories?: boolean;
}

export interface Plot {
  el: HTMLElement;
  set(d: PlotData): void;
  /** The plot as it is, on the background of the panel */
  image(): HTMLCanvasElement;
  destroy(): void;
}

const LEFT = 8;
const RIGHT = 58;
const FOOT = 20;
const GAP = 12;

interface Box {
  top: number;
  height: number;
  lo: number;
  hi: number;
}

/** Curves and bars on a canvas, with a crosshair and a tooltip for mouse, touch and arrow keys. */
export function createPlot(o: { label: string; onPick?(i: number): void }): Plot {
  const canvas = h('canvas', { class: 'st-plot-canvas' });
  const line = h('div', { class: 'st-plot-line', hidden: true });
  const tip = h('div', { class: 'st-plot-tip', hidden: true });
  const el = h('div', { class: 'st-plot', tabIndex: 0, role: 'img', 'aria-label': o.label }, canvas, line, tip);
  let data: PlotData | null = null;
  let at: number | null = null;
  let boxes: Box[] = [];
  let frame = 0;

  const width = (): number => Math.max(1, el.clientWidth - LEFT - RIGHT);
  /** Bars need room at both ends; lines begin at the edge. */
  const edge = (d: PlotData): number => (d.categories ? 0.5 : 0);
  const xOf = (d: PlotData, i: number): number => {
    const e = edge(d);
    return LEFT + ((i + e) / Math.max(1, d.n - 1 + 2 * e)) * width();
  };
  const indexAt = (d: PlotData, px: number): number => {
    const e = edge(d);
    return Math.max(0, Math.min(d.n - 1, Math.round(((px - LEFT) / width()) * Math.max(1, d.n - 1 + 2 * e) - e)));
  };

  const draw = (g: CanvasRenderingContext2D, w: number, hgt: number): void => {
    const d = data;
    const css = getComputedStyle(el);
    const ink = (name: string): string => css.getPropertyValue(name).trim() || name;
    g.clearRect(0, 0, w, hgt);
    boxes = [];
    if (!d || d.n === 0) return;
    g.font = `11px ${css.fontFamily}`;
    g.textBaseline = 'middle';
    // Names of marks stand above everything that is drawn.
    const above = d.marks?.length ? 22 : 6;
    const room = hgt - FOOT - GAP * (d.panes.length - 1) - above;
    const shares = d.panes.reduce((s, p) => s + p.share, 0);
    let top = above;
    for (const b of d.bands ?? []) {
      g.fillStyle = ink(b.color);
      const x = xOf(d, b.from);
      g.fillRect(x, 6, Math.max(1, xOf(d, b.to) - x), hgt - FOOT - 6);
    }
    for (const p of d.panes) {
      const height = (room * p.share) / shares;
      const [lo, hi] = limits(p);
      const box = { top, height, lo, hi };
      boxes.push(box);
      const y = (v: number): number => box.top + ((hi - v) / (hi - lo)) * height;
      g.textAlign = 'left';
      // Lines begin after the title where they would go through it.
      const named = p.title ? LEFT + 8 + g.measureText(p.title).width : LEFT;
      const startAt = (py: number): number => (Math.abs(py - top - 7) < 8 ? named : LEFT);
      for (const v of (p.ticks ?? niceTicks)(lo, hi, Math.max(1, Math.floor(height / 34)))) {
        const py = Math.round(y(v)) + 0.5;
        g.strokeStyle = ink('--border');
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(startAt(py), py);
        g.lineTo(w - RIGHT, py);
        g.stroke();
        g.fillStyle = ink('--text-muted');
        g.fillText((p.format ?? compact)(v), w - RIGHT + 6, py);
      }
      const across = p.level ?? (lo < 0 && hi > 0 ? 0 : undefined);
      if (across !== undefined && across >= lo && across <= hi) {
        const py = Math.round(y(across)) + 0.5;
        g.strokeStyle = ink('--border-strong');
        g.beginPath();
        g.moveTo(startAt(py), py);
        g.lineTo(w - RIGHT, py);
        g.stroke();
      }
      g.save();
      g.beginPath();
      g.rect(LEFT - 1, top - 2, w - LEFT - RIGHT + 2, height + 4);
      g.clip();
      for (const s of p.series) {
        if (s.kind === 'bars') bars(g, d, s, y, ink);
        else curve(g, d, s, y, ink);
      }
      g.restore();
      if (p.title) {
        g.fillStyle = ink('--text-muted');
        g.textAlign = 'left';
        g.fillText(p.title, LEFT + 2, top + 7);
      }
      top += height + GAP;
    }
    for (const m of d.marks ?? []) {
      const x = Math.round(xOf(d, m.x)) + 0.5;
      g.strokeStyle = ink('--text-muted');
      g.setLineDash([4, 3]);
      g.beginPath();
      g.moveTo(x, 6);
      g.lineTo(x, hgt - FOOT);
      g.stroke();
      g.setLineDash([]);
      g.fillStyle = ink('--text');
      const right = x > w * 0.7;
      g.textAlign = right ? 'right' : 'left';
      g.fillText(m.label, x + (right ? -5 : 5), 14);
    }
    labels(g, d, w, hgt, ink('--text-muted'));
  };

  const labels = (g: CanvasRenderingContext2D, d: PlotData, w: number, hgt: number, color: string): void => {
    g.fillStyle = color;
    g.textAlign = 'center';
    let free = -Infinity;
    let said = '';
    const step = d.categories ? 1 : Math.max(1, Math.floor(d.n / Math.max(2, Math.floor(width() / 96))));
    for (let i = d.categories ? 0 : Math.floor(step / 2); i < d.n; i += step) {
      const text = d.label(i);
      if (!text || (!d.categories && text === said)) continue;
      const half = g.measureText(text).width / 2;
      const x = xOf(d, i);
      if (x - half < free || x - half < 0 || x + half > w) continue;
      g.fillText(text, x, hgt - FOOT / 2 + 1);
      free = x + half + 10;
      said = text;
    }
  };

  const curve = (g: CanvasRenderingContext2D, d: PlotData, s: PlotSeries, y: (v: number) => number, ink: (n: string) => string): void => {
    g.beginPath();
    let open = false;
    let first = 0;
    let last = 0;
    // Thousands of points on a few hundred pixels: of each pixel the lowest and the highest are enough.
    const dense = s.y.length > width() * 3;
    let column = { x: NaN, lo: 0, hi: 0 };
    for (let i = 0; i < s.y.length; i++) {
      const v = s.y[i];
      if (v === null || !Number.isFinite(v)) {
        open = false;
        continue;
      }
      const x = xOf(d, s.x?.[i] ?? i);
      if (dense && open && Math.round(x) === column.x) {
        if (v >= column.lo && v <= column.hi) continue;
        column = { x: column.x, lo: Math.min(v, column.lo), hi: Math.max(v, column.hi) };
      } else column = { x: Math.round(x), lo: v, hi: v };
      if (open) g.lineTo(x, y(v));
      else {
        g.moveTo(x, y(v));
        first = x;
      }
      last = x;
      open = true;
    }
    g.strokeStyle = ink(s.color);
    g.lineWidth = 2;
    g.lineJoin = 'round';
    g.setLineDash([...(s.dash ?? [])]);
    g.stroke();
    g.setLineDash([]);
    if (s.dots) {
      // A ring of the background keeps dots of several lines apart.
      g.fillStyle = ink(s.color);
      g.strokeStyle = ink('--bg');
      s.y.forEach((v, i) => {
        if (v === null || !Number.isFinite(v)) return;
        g.beginPath();
        g.arc(xOf(d, s.x?.[i] ?? i), y(v), 4, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      });
    }
    if (!s.fill || !open) return;
    g.lineTo(last, y(0));
    g.lineTo(first, y(0));
    g.closePath();
    g.fillStyle = ink(s.fill);
    g.fill();
  };

  const bars = (g: CanvasRenderingContext2D, d: PlotData, s: PlotSeries, y: (v: number) => number, ink: (n: string) => string): void => {
    const pitch = width() / Math.max(1, d.categories ? d.n : (s.x?.length ?? d.n));
    const [slot, of] = s.slot ?? [0, 1];
    const group = Math.min(of * 28, Math.max(1, pitch - (pitch > 6 ? 2 : pitch > 3 ? 1 : 0)));
    const one = Math.max(1, group / of - (of > 1 ? 1 : 0));
    for (let i = 0; i < s.y.length; i++) {
      const v = s.y[i];
      if (v === null || !Number.isFinite(v) || v === 0) continue;
      const x = xOf(d, s.x?.[i] ?? i) - group / 2 + (slot * group) / of;
      const end = y(v);
      const from = y(0);
      const tall = Math.max(1, Math.abs(end - from));
      g.fillStyle = ink(v < 0 && s.negative ? s.negative : s.color);
      const r = Math.min(3, one / 2, tall);
      g.beginPath();
      if (v > 0) g.roundRect(x, from - tall, one, tall, [r, r, 0, 0]);
      else g.roundRect(x, from, one, tall, [0, 0, r, r]);
      g.fill();
    }
  };

  const paint = (): void => {
    frame = 0;
    const w = el.clientWidth;
    const hgt = el.clientHeight;
    if (w === 0 || hgt === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hgt * dpr);
    const g = canvas.getContext('2d');
    if (!g) return;
    g.scale(dpr, dpr);
    draw(g, w, hgt);
    point(at);
  };
  const redraw = (): void => {
    if (!frame) frame = requestAnimationFrame(paint);
  };

  const point = (i: number | null): void => {
    at = i;
    line.hidden = tip.hidden = i === null || !data || data.n === 0;
    if (i === null || !data || data.n === 0) return;
    const x = xOf(data, i);
    line.style.left = `${Math.round(x)}px`;
    const { title, rows } = data.tip(i);
    tip.replaceChildren(
      h('div', { class: 'st-plot-tip-title' }, title),
      ...rows.map((r) =>
        h('div', { class: 'st-plot-tip-row' }, h('i', { class: r.color ? 'st-dot' : '', style: r.color ? { background: `var(${r.color})` } : undefined }), h('span', null, r.label), h('b', { class: r.tone ?? '' }, r.value)),
      ),
    );
    const w = tip.offsetWidth;
    tip.style.left = `${Math.max(4, x + 14 + w > el.clientWidth ? x - 14 - w : x + 14)}px`;
  };

  const follow = (ev: PointerEvent): void => {
    if (!data || data.n === 0) return;
    point(indexAt(data, ev.clientX - el.getBoundingClientRect().left));
  };
  el.addEventListener('pointermove', follow);
  el.addEventListener('pointerdown', follow);
  el.addEventListener('pointerleave', (ev) => ev.pointerType === 'mouse' && point(null));
  el.addEventListener('blur', () => point(null));
  if (o.onPick) el.addEventListener('click', () => at !== null && o.onPick?.(at));
  el.addEventListener('keydown', (ev) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -20, PageDown: 20 }[ev.key];
    if (step && data) point(Math.max(0, Math.min(data.n - 1, (at ?? (step > 0 ? -1 : data.n)) + step)));
    else if (ev.key === 'Enter' && at !== null) o.onPick?.(at);
    else return;
    ev.preventDefault();
  });

  const size = new ResizeObserver(redraw);
  size.observe(el);
  const theme = new MutationObserver(redraw);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  return {
    el,
    set(d) {
      data = d;
      if (at !== null && at >= d.n) at = null;
      redraw();
    },
    image() {
      paint();
      const out = document.createElement('canvas');
      out.width = canvas.width;
      out.height = canvas.height;
      const g = out.getContext('2d') as CanvasRenderingContext2D;
      g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--panel').trim() || '#fff';
      g.fillRect(0, 0, out.width, out.height);
      g.drawImage(canvas, 0, 0);
      return out;
    },
    destroy() {
      cancelAnimationFrame(frame);
      size.disconnect();
      theme.disconnect();
      el.remove();
    },
  };
}

/** Lowest and highest value of a pane, with a little air. */
export function limits(p: PlotPane): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  const take = (v: number | null | undefined): void => {
    if (v === null || v === undefined || !Number.isFinite(v)) return;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  };
  for (const s of p.series) for (const v of s.y) take(v);
  if (p.level !== undefined) take(p.level);
  if (lo > hi) return [0, 1];
  if (p.zero) {
    take(0);
    take(-0);
  }
  if (lo === hi) return lo === 0 ? [-1, 1] : [lo - Math.abs(lo) * 0.01, hi + Math.abs(hi) * 0.01];
  const air = (hi - lo) * 0.06;
  return [p.zero && lo === 0 ? 0 : lo - air, p.zero && hi === 0 ? 0 : hi + air];
}

/** What the colours mean; not needed for a single series. */
export function legendOf(items: Array<{ label: string; color: string }>): HTMLElement {
  return h('div', { class: 'st-legend' }, items.map((i) => {
    const text = h('span');
    setText(text, i.label);
    return h('span', { class: 'st-legend-item' }, h('i', { class: 'st-dot', style: { background: `var(${i.color})` } }), text);
  }));
}
