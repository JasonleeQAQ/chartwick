import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import type { ChartController } from '../controller';
import type { PaneRect } from '../panes';
import type { Further, Side } from '../scales';
import { FONT } from '../theme';
import type { AnySeries } from '../types/registry';
import { baseOf, stretched, ticksOf, type Reading, type Tick } from './ticks';

/** Beside a number, and what a column has at least */
const PAD = 5;
const LEAST = 34;
/** Share of the chart's width for the axes at one edge */
const MOST = 0.2;

interface Column extends Further {
  /** From the edge of the plot outwards, 0 first */
  at: number;
  rect: PaneRect;
  reading: Reading;
  cross: HTMLElement;
  ticks: Tick[];
}

const NUMBER: Record<'percent' | 'indexed', (v: number) => string> = { percent: (v) => `${v.toFixed(2)}%`, indexed: (v) => v.toFixed(2) };

/** How a scale of the chart is to be read. The library has no words for its hidden ones; heights and prices it tells of all. */
export function readingOf(c: ChartController, scale: string, series: AnySeries, height: number): Reading | null {
  const mode = c.scales.get(scale).mode ?? 'normal';
  const format = (v: number): string => series.priceFormatter().format(v);
  const plain: Reading = { height, at: (y) => series.coordinateToPrice(y), y: (v) => series.priceToCoordinate(v), text: format };
  if (mode !== 'percent' && mode !== 'indexed') return plain;
  const api = c.scales.api(scale);
  const range = api?.getVisibleRange();
  if (!api || !range) return null;
  const { top, bottom } = api.options().scaleMargins;
  const [high, low] = [series.coordinateToPrice(top * height), series.coordinateToPrice(height - 1 - bottom * height)];
  if (high === null || low === null) return null;
  const base = baseOf(mode, range, { from: Math.min(high, low), to: Math.max(high, low) });
  if (!base) return null;
  const from = mode === 'percent' ? 0 : 100;
  const share = (price: number): number => (price / base - 1) * 100 + from;
  return {
    height,
    at: (y) => ((p) => (p === null ? null : share(p)))(plain.at(y)),
    y: (v) => plain.y(((v - from) / 100 + 1) * base),
    text: NUMBER[mode],
  };
}

/** The further axes at one edge of the chart, in the room beside the library's own. */
export class Strip {
  readonly el: HTMLElement;
  private readonly canvas = h('canvas');
  private readonly g = this.canvas.getContext('2d');
  private columns: Column[] = [];
  private widths: number[] = [];
  private own = 0;
  private box = { left: 0, width: 0, height: 0 };
  private drag: { column: Column; id: number; start: number; range: { from: number; to: number }; moved: boolean } | null = null;
  private readonly crosses = new Map<string, HTMLElement>();
  private readonly off: () => void;

  constructor(
    private readonly c: ChartController,
    private readonly side: Side,
  ) {
    this.el = h('div', { class: 'axes', data: { overChart: '', side }, hidden: true }, this.canvas);
    c.root.append(this.el);
    this.off = menuTarget(this.el, (p) => {
      const col = this.find(p.x, p.y);
      if (!col) return null;
      const y = p.y - this.top() - col.rect.top;
      return { target: 'chart.priceAxis', chart: c, pane: col.pane, price: c.scales.priceAt(col.scale, y) ?? undefined, data: { side, scale: col.scale } };
    });
    this.el.addEventListener('pointerdown', (ev) => this.press(ev));
    this.el.addEventListener('pointermove', (ev) => (this.drag ? this.stretch(ev) : this.point(ev)));
    for (const type of ['pointerup', 'pointercancel'] as const) this.el.addEventListener(type, (ev) => ev.pointerId === this.drag?.id && (this.drag = null));
    this.el.addEventListener('dblclick', (ev) => {
      const col = this.find(ev.clientX, ev.clientY);
      if (col) c.scales.set(col.scale, { auto: true });
    });
  }

  destroy(): void {
    this.off();
    this.el.remove();
  }

  /** For tests. */
  state = (): Array<{ scale: string; left: number; top: number; width: number; height: number; ticks: Tick[] }> =>
    this.columns.map((k) => ({ scale: k.scale, left: this.box.left + this.x(k), top: k.rect.top, width: this.widths[k.at], height: k.rect.height, ticks: k.ticks }));

  private top = (): number => this.c.pointer.box().top;

  private find(clientX: number, clientY: number): Column | null {
    const { left, top } = this.c.pointer.box();
    const x = clientX - left - this.box.left;
    const y = clientY - top;
    return this.columns.find((k) => x >= this.x(k) && x < this.x(k) + this.widths[k.at] && y >= k.rect.top && y <= k.rect.top + k.rect.height) ?? null;
  }

  /** Left edge of a column in the strip. */
  private x(k: Column): number {
    const before = this.widths.slice(0, k.at).reduce((a, b) => a + b, 0);
    return this.side === 'right' ? before : this.box.width - before - this.widths[k.at];
  }

  // --- Drawing ------------------------------------------------------------------

  draw(all: Further[]): void {
    const { c, side } = this;
    const mine = all.filter((f) => f.side === side);
    if (mine.length === 0 || !this.g) {
      if (this.el.hidden) return;
      this.columns = [];
      this.el.hidden = true;
      this.crosses.forEach((el) => el.remove());
      this.crosses.clear();
      c.scales.setRoom(side, 0, 0);
      return;
    }
    const rects = c.panes.rects();
    const count = new Map<string, number>();
    this.columns = mine.flatMap((f) => {
      const rect = rects.find((r) => r.id === f.pane);
      const reading = rect && readingOf(c, f.scale, f.series[0], rect.height);
      if (!rect || !reading) return [];
      const at = count.get(f.pane) ?? 0;
      count.set(f.pane, at + 1);
      return [{ ...f, at, rect, reading, cross: this.crossOf(f.scale), ticks: [] }];
    });
    this.measure(rects);
    this.place(rects);
    this.paint();
  }

  private crossOf(scale: string): HTMLElement {
    let el = this.crosses.get(scale);
    if (!el) {
      el = h('div', { class: 'axis-cross', hidden: true });
      this.crosses.set(scale, el);
      this.el.append(el);
    }
    return el;
  }

  private font = (): string => `${this.c.settings.get().canvas.fontSize}px ${FONT}`;

  private textWidth(reading: Reading): number {
    const g = this.g as CanvasRenderingContext2D;
    return Math.max(...[0, reading.height].map((y) => reading.at(y)).map((v) => (v === null ? 0 : g.measureText(reading.text(v)).width)));
  }

  /** Room for the columns and for the library's own axis, whose width alone it does not tell. */
  private measure(rects: PaneRect[]): void {
    const { c, side } = this;
    const g = this.g as CanvasRenderingContext2D;
    g.font = this.font();
    const { fontSize } = c.settings.get().canvas;
    const need: number[] = [];
    for (const k of this.columns) need[k.at] = Math.max(need[k.at] ?? LEAST, Math.ceil(this.textWidth(k.reading)) + PAD * 2);
    // Wider at once, narrower only when it is worth moving the chart for it.
    // On a phone the bars go before the numbers: only as many columns as leave them room, one at least.
    let sum = 0;
    const fits = need.findIndex((w, i) => (sum += w) > c.root.clientWidth * MOST && i > 0);
    if (fits > 0) {
      need.length = fits;
      this.columns = this.columns.filter((k) => k.at < fits);
    }
    this.widths = need.map((w, i) => (this.widths[i] >= w && this.widths[i] < w + 12 ? this.widths[i] : w + 2));
    let text = c.settings.get().scales.countdown ? g.measureText('00:00:00').width : 0;
    for (const r of rects) {
      const main = side === c.scales.side();
      const scale = main ? r.id : c.scales.second(r.id);
      const series = main ? c.panes.anchor(r.id) : c.scales.seriesOf(scale);
      const reading = series && readingOf(c, scale, series, r.height);
      if (reading) text = Math.max(text, this.textWidth(reading));
    }
    // Border, tick, its own space for labels, and twice the space beside the text, which grows with the letters.
    const own = Math.ceil(1 + 5 + 5 + (fontSize / 12) * 10 + Math.max(text, main0(rects)));
    this.own = this.own >= own && this.own < own + 10 ? this.own : own + 4;
    c.scales.setRoom(side, this.own, this.widths.reduce((a, b) => a + b, 0));
  }

  private place(rects: PaneRect[]): void {
    const { c, side } = this;
    const last = rects[rects.length - 1];
    const axis = c.lwc.priceScale(side).width();
    const width = this.widths.reduce((a, b) => a + b, 0);
    const height = last.top + last.height;
    this.box = { left: side === 'right' ? last.left + last.width + axis - width : 0, width, height };
    // Until the chart has made the room there is none.
    this.el.hidden = axis < width + LEAST;
    Object.assign(this.el.style, { left: `${this.box.left}px`, width: `${width}px`, height: `${height}px` });
    const k = window.devicePixelRatio || 1;
    const [w, hh] = [Math.round(width * k), Math.round(height * k)];
    if (this.canvas.width !== w || this.canvas.height !== hh) {
      Object.assign(this.canvas, { width: w, height: hh });
      Object.assign(this.canvas.style, { width: `${width}px`, height: `${height}px` });
    }
  }

  private paint(): void {
    const g = this.g as CanvasRenderingContext2D;
    const k = window.devicePixelRatio || 1;
    const p = this.c.palette();
    const { fontSize } = this.c.settings.get().canvas;
    const text = this.c.settings.get().canvas.textColor || p.text;
    g.setTransform(k, 0, 0, k, 0, 0);
    g.clearRect(0, 0, this.box.width, this.box.height);
    g.font = this.font();
    g.textBaseline = 'middle';
    const line = fontSize + 5;
    for (const col of this.columns) {
      const x = this.x(col);
      const width = this.widths[col.at];
      const { top, height } = col.rect;
      g.save();
      g.beginPath();
      g.rect(x, top, width, height);
      g.clip();
      g.fillStyle = p.border;
      g.fillRect(this.side === 'right' ? x : x + width - 1, top, 1, height);
      g.fillStyle = text;
      col.ticks = ticksOf(col.reading, fontSize * 3.2, this.c.scales.get(col.scale).mode === 'log');
      const marks = this.newest(col, line);
      // A number half under a label reads like another one.
      for (const m of col.ticks) if (!marks.some((k) => Math.abs(k.y - m.y) < line - 2)) g.fillText(m.text, x + PAD, top + m.y + 1);
      for (const m of marks) {
        g.fillStyle = m.color;
        g.fillRect(x + 1, top + m.y - line / 2, width - 1, line);
        g.fillStyle = inkOn(m.color);
        g.fillText(m.text, x + PAD, top + m.y + 1);
      }
      g.restore();
    }
  }

  /** The newest value of each series, in its colour: that also says whose scale it is. */
  private newest(col: Column, line: number): Array<{ y: number; text: string; color: string }> {
    const { rect, reading, series } = col;
    let edge = 0;
    const marks = series.flatMap((s) => {
      if (!s.options().visible) return [];
      const v = s.lastValueData(true);
      const y = v.noData ? null : s.priceToCoordinate(v.price);
      if (v.noData || y === null) return [];
      const shown = reading.at(y);
      return shown === null ? [] : [{ y, text: reading.text(shown), color: v.color }];
    });
    return marks
      .sort((a, b) => a.y - b.y)
      .map((m) => {
        const y = Math.min(rect.height - line / 2, Math.max(line / 2, edge, m.y));
        edge = y + line;
        return { ...m, y };
      });
  }

  /** What the crosshair's height is on each scale of its pane. */
  crosshair(pane: string | null, y: number): void {
    for (const el of this.crosses.values()) if (!this.columns.some((k) => k.cross === el)) el.hidden = true;
    const level = this.c.settings.get().canvas.crosshairLines !== 'vert';
    for (const k of this.columns) {
      const v = level && k.pane === pane && this.c.crosshair ? k.reading.at(y) : null;
      k.cross.hidden = v === null;
      if (v === null) continue;
      setText(k.cross, k.reading.text(v));
      const { fontSize } = this.c.settings.get().canvas;
      Object.assign(k.cross.style, {
        background: this.c.palette().labelBg,
        font: this.font(),
        lineHeight: `${fontSize + 7}px`,
        width: `${this.widths[k.at] - 1}px`,
        transform: `translate(${this.x(k) + 1}px, ${Math.round(k.rect.top + y - (fontSize + 7) / 2)}px)`,
      });
    }
  }

  // --- The pointer ----------------------------------------------------------------

  private press(ev: PointerEvent): void {
    const column = ev.button === 0 ? this.find(ev.clientX, ev.clientY) : null;
    if (!column || !this.linear(column)) return;
    const range = this.c.scales.api(column.scale)?.getVisibleRange();
    if (!range) return;
    this.drag = { column, id: ev.pointerId, start: ev.clientY - this.top() - column.rect.top, range, moved: false };
    this.el.setPointerCapture(ev.pointerId);
  }

  /** In the other modes the library takes no range from outside. */
  private linear = (k: Column): boolean => (this.c.scales.get(k.scale).mode ?? 'normal') === 'normal';

  private stretch(ev: PointerEvent): void {
    const d = this.drag;
    if (!d || ev.pointerId !== d.id) return;
    const y = ev.clientY - this.top() - d.column.rect.top;
    if (!d.moved && Math.abs(y - d.start) < 3) return;
    d.moved = true;
    this.c.scales.api(d.column.scale)?.setVisibleRange(stretched(d.range, d.column.rect.height, d.start, y));
  }

  private point(ev: PointerEvent): void {
    const k = this.find(ev.clientX, ev.clientY);
    this.el.style.cursor = k && this.linear(k) ? 'ns-resize' : 'default';
    this.el.dataset.tip = k ? k.names.join(', ') : '';
  }
}

/** What the library takes where a pane has no numbers */
const main0 = (rects: PaneRect[]): number => (rects.length > 0 ? 34 : 0);

/** Black or white, whichever reads better on a colour. */
function inkOn(color: string): string {
  const m = /^#(..)(..)(..)/.exec(color) ?? /(\d+),\s*(\d+),\s*(\d+)/.exec(color);
  if (!m) return '#fff';
  const [r, g, b] = m.slice(1, 4).map((x) => (color.startsWith('#') ? parseInt(x, 16) : Number(x)));
  return r * 0.299 + g * 0.587 + b * 0.114 > 165 ? '#131722' : '#fff';
}
