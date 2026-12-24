import { t } from '../../../core/i18n';
import type { TileChart, TileObject } from '../../../net/types';
import { h, setText } from '../../../ui/dom';
import type { TileHandle } from './handle';
import { chartTexts, xText, yText, type TileStyle } from './model';
import { paintChart, scalesOf, ticksOf, type Frame } from './paint';
import { isWhole, rangeOf, whole, within, zoomed, type Range, type Span } from './scale';

const FOOT = 22;

interface Drag {
  id: number;
  on: 'x' | 'y' | 'plot';
  x: number;
  y: number;
  span: Span;
  range: Range;
}

/** A chart of a tile. Its axes are dragged to zoom, a closer view is dragged to move. */
export class ChartTile implements TileHandle {
  readonly kind = 'chart';
  readonly el: HTMLElement;
  readonly sort = null;
  private readonly canvas = h('canvas', { class: 'tile-canvas' });
  private readonly cross = h('div', { class: 'tile-cross', hidden: true });
  private readonly tip = h('div', { class: 'tile-tip', role: 'status', hidden: true });
  private readonly names = h('div', { class: 'tile-names' });
  private readonly none = h('div', { class: 'tile-none' }, t('output.tiles.noValues'));
  private readonly area: HTMLElement;
  private readonly seen: ResizeObserver;
  private of: TileObject;
  private chart: TileChart = { yFormat: 'price', precision: 2, x: [], plots: [] };
  private style: TileStyle = { decimals: 2, time: { zone: 'UTC' } };
  /** Null for all there is, which grows with it */
  private span: Span | null = null;
  private own: Range | null = null;
  private at: number | null = null;
  private frame: Frame = { width: 0, height: 0, axis: 60, foot: FOOT };
  private range: Range = { lo: 0, hi: 1 };
  private drag: Drag | null = null;
  private soon = 0;

  constructor(of: TileObject, private readonly changed: () => void) {
    this.of = of;
    this.area = h('div', { class: 'tile-plot', tabIndex: 0, role: 'img' }, this.canvas, this.cross, this.tip, this.none);
    this.el = h('div', { class: 'tile-body chart' }, this.names, this.area);
    this.seen = new ResizeObserver(() => this.redraw());
    this.seen.observe(this.area);
    this.listen();
  }

  get marked(): boolean {
    return false;
  }
  get zoomed(): boolean {
    return this.span !== null || this.own !== null;
  }

  texts = (): string[][] => chartTexts(this.of, this.chart, this.style);
  setSort(): void {}

  reset(): void {
    this.span = this.own = null;
    this.redraw();
    this.changed();
  }

  update(of: TileObject, style: TileStyle): void {
    const chart = of.chart;
    if (!chart) return;
    const more = chart.x.length - this.chart.x.length;
    // Who looks at the newest values goes on doing so.
    if (this.span && more > 0 && this.span.to >= whole(this.chart.x.length).to - 0.01) this.span = { from: this.span.from + more, to: this.span.to + more };
    this.of = of;
    this.chart = chart;
    this.style = style;
    this.none.hidden = chart.plots.some((p) => p.y.some((v) => v !== null));
    const names = JSON.stringify(chart.plots.map((p) => [p.title, p.color]));
    if (names !== this.names.dataset.of) {
      this.names.dataset.of = names;
      this.names.replaceChildren(...chart.plots.filter((p) => p.title).map((p) => h('span', { class: 'tile-name' }, h('i', { style: { background: p.color ?? 'transparent' } }), p.title)));
      this.names.hidden = this.names.childElementCount === 0;
    }
    this.area.setAttribute('aria-label', [of.title, of.description].filter(Boolean).join('. '));
    this.redraw();
  }

  destroy(): void {
    this.seen.disconnect();
    cancelAnimationFrame(this.soon);
  }

  private redraw(): void {
    if (!this.soon) this.soon = requestAnimationFrame(() => this.draw());
  }

  private now(): Span {
    return this.span ? within(this.span, this.chart.x.length) : whole(this.chart.x.length);
  }

  private draw(): void {
    this.soon = 0;
    const [width, height] = [this.area.clientWidth, this.area.clientHeight];
    const g = this.canvas.getContext('2d');
    if (!g || width < 40 || height < 40) return;
    const css = getComputedStyle(this.area);
    const ink = (name: string): string => css.getPropertyValue(name).trim();
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
    g.scale(ratio, ratio);
    const { chart, style } = this;
    const span = this.now();
    this.range = this.own ?? rangeOf(chart, span);
    const say = { x: (i: number) => (i in chart.x ? xText(chart, chart.x[i], style) : ''), y: (v: number) => yText(chart, v, style) };
    const font = `11px ${css.fontFamily}`;
    g.font = font;
    const axis = Math.ceil(Math.max(36, ...ticksOf(this.range, height - FOOT, say.y).map((x) => g.measureText(x.text).width))) + 12;
    this.frame = { width, height, axis: Math.min(axis, width / 2), foot: FOOT };
    this.area.style.setProperty('--tile-axis', `${this.frame.axis}px`);
    paintChart(g, chart, this.frame, span, this.range, { font, text: ink('--text-muted'), grid: ink('--border'), strong: ink('--border-strong') }, say);
    this.point(this.at);
  }

  /** Shows what the plots are at a position. */
  private point(i: number | null): void {
    const { chart, style } = this;
    const here = i !== null && i in chart.x && chart.plots.length > 0;
    this.at = here ? i : null;
    this.cross.hidden = this.tip.hidden = !here;
    if (!here || i === null) return;
    const x = scalesOf(this.frame, this.now(), this.range).x(i);
    const right = this.frame.width - this.frame.axis;
    if (x < -1 || x > right + 1) {
      this.cross.hidden = this.tip.hidden = true;
      return;
    }
    this.cross.style.left = `${Math.round(x)}px`;
    this.tip.replaceChildren(
      h('div', { class: 'tile-tip-x' }, xText(chart, chart.x[i], style)),
      ...chart.plots.map((p) => {
        const v = p.y[i];
        const value = h('b');
        setText(value, typeof v === 'number' ? yText(chart, v, style) : '∅');
        return h('div', { class: 'tile-tip-row' }, h('i', { style: { background: p.colors?.[i] ?? p.color ?? 'transparent' } }), h('span', null, p.title ?? ''), value);
      }),
    );
    const w = this.tip.offsetWidth;
    this.tip.style.left = `${Math.max(2, x + 12 + w > right ? x - 12 - w : x + 12)}px`;
  }

  private listen(): void {
    const { area } = this;
    const place = (ev: MouseEvent): { x: number; y: number; on: Drag['on'] } => {
      const b = area.getBoundingClientRect();
      const [x, y] = [ev.clientX - b.left, ev.clientY - b.top];
      return { x, y, on: x > this.frame.width - this.frame.axis ? 'y' : y > this.frame.height - FOOT ? 'x' : 'plot' };
    };
    const positionAt = (x: number): number => {
      const s = this.now();
      return s.from + (x / (this.frame.width - this.frame.axis)) * (s.to - s.from);
    };
    const near = (x: number): number => Math.min(this.chart.x.length - 1, Math.max(0, Math.round(positionAt(x))));
    area.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || this.chart.x.length === 0) return;
      const { x, y, on } = place(ev);
      this.drag = { id: ev.pointerId, on, x, y, span: this.now(), range: this.range };
      if (on !== 'plot' || this.zoomed) area.setPointerCapture(ev.pointerId);
      if (ev.pointerType !== 'mouse' && on === 'plot') this.point(near(x));
    });
    area.addEventListener('pointermove', (ev) => {
      const { x, y, on } = place(ev);
      const d = this.drag;
      if (!d || d.id !== ev.pointerId) {
        area.dataset.on = on;
        return this.point(on === 'plot' ? near(x) : null);
      }
      this.move(d, x, y);
      if (d.on === 'plot') this.point(near(x));
    });
    const end = (ev: PointerEvent): void => {
      if (this.drag?.id !== ev.pointerId) return;
      this.drag = null;
      this.changed();
    };
    area.addEventListener('pointerup', end);
    area.addEventListener('pointercancel', end);
    area.addEventListener('pointerleave', (ev) => ev.pointerType === 'mouse' && !this.drag && this.point(null));
    area.addEventListener('blur', () => this.point(null));
    area.addEventListener('dblclick', () => this.reset());
    area.addEventListener(
      'wheel',
      (ev) => {
        const { x, on } = place(ev);
        // Over the plots the wheel goes through the panel, as everywhere in it.
        if ((on === 'plot' && !ev.ctrlKey && !ev.metaKey) || ev.deltaY === 0) return;
        ev.preventDefault();
        const by = ev.deltaY > 0 ? 1.2 : 1 / 1.2;
        if (on === 'y') this.stretch(this.range, by);
        else this.look(zoomed(this.now(), by, positionAt(Math.min(x, this.frame.width - this.frame.axis)), this.chart.x.length));
        this.changed();
      },
      { passive: false },
    );
    area.addEventListener('keydown', (ev) => {
      const n = this.chart.x.length;
      const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -20, PageDown: 20, Home: -n, End: n }[ev.key];
      const by = { '+': 1 / 1.4, '=': 1 / 1.4, '-': 1.4 }[ev.key];
      if (ev.ctrlKey || ev.metaKey || ev.altKey || n === 0) return;
      if (step !== undefined) {
        const i = Math.min(n - 1, Math.max(0, (this.at ?? (step > 0 ? -1 : n)) + step));
        const s = this.now();
        if (i < s.from || i > s.to) this.look(within({ from: s.from + (i < s.from ? i - s.from - 0.5 : i - s.to + 0.5), to: s.to + (i < s.from ? i - s.from - 0.5 : i - s.to + 0.5) }, n));
        this.point(i);
      } else if (by) {
        this.look(zoomed(this.now(), by, this.at ?? this.now().to, n));
        this.changed();
      } else if (ev.key === 'Escape' && this.zoomed) this.reset();
      else return;
      ev.preventDefault();
      ev.stopPropagation();
    });
  }

  private look(s: Span): void {
    this.span = isWhole(s, this.chart.x.length) ? null : s;
    this.redraw();
  }

  private stretch(r: Range, by: number): void {
    const [middle, half] = [(r.lo + r.hi) / 2, ((r.hi - r.lo) / 2) * by];
    if (!(half > Math.abs(middle) * 1e-12) || !Number.isFinite(half * 2)) return;
    this.own = { lo: middle - half, hi: middle + half };
    this.redraw();
  }

  private move(d: Drag, x: number, y: number): void {
    const [w, tall, n] = [this.frame.width - this.frame.axis, this.frame.height - FOOT, this.chart.x.length];
    if (d.on === 'x') {
      if (Math.abs(x - d.x) < 3 && !this.span) return;
      // As on the chart: to the right it comes closer, and the newest stay where they are.
      this.look(zoomed(d.span, Math.max(10, w - x) / Math.max(10, w - d.x), d.span.to, n));
    } else if (d.on === 'y') {
      if (Math.abs(y - d.y) < 3 && !this.own) return;
      this.stretch(d.range, (y + tall * 0.2) / (d.y + tall * 0.2));
    } else if (this.zoomed) {
      const by = ((d.x - x) / w) * (d.span.to - d.span.from);
      this.look(within({ from: d.span.from + by, to: d.span.to + by }, n));
      if (this.own) {
        const up = ((y - d.y) / tall) * (d.range.hi - d.range.lo);
        this.own = { lo: d.range.lo + up, hi: d.range.hi + up };
      }
    }
  }
}
