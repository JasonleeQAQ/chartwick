import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  PrimitivePaneViewZOrder,
  Time,
} from 'lightweight-charts';
import type { ChartController } from '../chart/controller';
import { FONT } from '../chart/theme';
import { withAlpha } from '../ui/color';
import { axisLabel, fadeBeside, labelWidth, spread } from './axis-labels';
import type { GeoCtx, OlderBars, VolumeSource } from './context';
import { handlesOf, offScreen, spanOfPoints } from './edit';
import type { Pt } from './geometry';
import { hitShapes, TOLERANCE, TOUCH_TOLERANCE, touchesRect, type ShapeHit } from './hittest';
import type { Anchor, Drawing } from './model';
import { axisPrice, paneContext, paneView, sameView, type ViewState } from './pane-context';
import { tool, type Handle } from './registry';
import { drawHandles, drawShapes, type Surface } from './render';
import { drawable, type Shape } from './shapes';
import { BLUE } from './style';

/** What the layer asks its manager for. */
export interface LayerSource {
  readonly c: ChartController;
  /** Grows with every change of the bars */
  readonly version: number;
  readonly volume?: VolumeSource;
  readonly older?: OlderBars;
  /** Visible drawings of the pane, lowest first */
  drawings(pane: string): readonly Drawing[];
  isActive(id: string): boolean;
  isSelected(id: string): boolean;
  /** Where a finger aims with a tool, as the point would be set there */
  aimed?(pane: string): Anchor | null;
  /** A drawing threw and is not on the chart */
  fail?(d: Drawing, err: unknown): void;
  /** Passing things above everything: the drawing being made, the ruler, the lasso */
  overlay(pane: string, ctx: GeoCtx): { shapes: Shape[]; handles: Handle[] };
}

export interface LayerHit extends ShapeHit {
  d: Drawing;
  handle?: Handle;
}

interface Cached {
  d: Drawing;
  active: boolean;
  shapes: readonly Shape[];
}

const HANDLE = 5;
const TOUCH_HANDLE = 8;
/** Half the height of a label on an axis */
const LABEL = 10;
/** Colour of the labels of a point that is being aimed at: not that of one that is set */
const AIM = '#5d606b';

/** Draws the drawings of one pane and finds the one under the pointer from the same shapes. */
export class PaneLayer implements ISeriesPrimitive<Time> {
  private update: (() => void) | null = null;
  private view: ViewState | null = null;
  private ctx: GeoCtx | null = null;
  private activeCtx: GeoCtx | null = null;
  private cache = new Map<string, Cached>();
  private readonly views: readonly IPrimitivePaneView[];
  touch = false;

  constructor(
    private readonly src: LayerSource,
    readonly pane: string,
  ) {
    this.views = [
      this.paneView('bottom', (g) => this.paint(g, (d) => d.z < 0)),
      this.paneView('normal', (g) => this.paint(g, (d) => d.z >= 0)),
      this.paneView('top', (g) => this.paintTop(g)),
    ];
  }

  attached(p: { requestUpdate: () => void }): void {
    this.update = p.requestUpdate;
  }
  detached(): void {
    this.update = null;
  }
  updateAllViews(): void {
    this.context();
  }
  redraw(): void {
    this.update?.();
  }
  paneViews = (): readonly IPrimitivePaneView[] => this.views;

  private paneView(order: PrimitivePaneViewZOrder, paint: (g: Surface) => void): IPrimitivePaneView {
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => {
        const ctx = this.context();
        if (!ctx) return;
        target.useBitmapCoordinateSpace((s) => {
          s.context.save();
          paint({ ctx: s.context, w: s.mediaSize.width, h: s.mediaSize.height, hpr: s.horizontalPixelRatio, vpr: s.verticalPixelRatio, measure: ctx.measure });
          s.context.restore();
        });
      },
    };
    return { zOrder: () => order, renderer: () => renderer };
  }

  /** The current geometry context. Computed shapes are dropped when the view is not the same any more. */
  context(): GeoCtx | null {
    const view = paneView(this.src.c, this.pane, this.src.version);
    if (!view) {
      this.view = this.ctx = this.activeCtx = null;
      this.cache.clear();
      return null;
    }
    if (!this.view || !this.ctx || !sameView(this.view, view)) {
      this.view = view;
      this.ctx = paneContext(this.src.c, this.pane, view, this.src.volume, this.src.older);
      this.activeCtx = { ...this.ctx, active: true };
      this.cache.clear();
    }
    return this.ctx;
  }

  /** Where d can be taken hold of */
  grips(d: Drawing): Handle[] {
    const ctx = this.context();
    return ctx ? this.each(d, () => handlesOf(d, ctx), []) : [];
  }

  shapes(d: Drawing): readonly Shape[] {
    const active = this.src.isActive(d.id);
    const known = this.cache.get(d.id);
    if (known && known.d === d && known.active === active) return known.shapes;
    const ctx = active ? this.activeCtx : this.ctx;
    let shapes: readonly Shape[] = [];
    if (ctx && !offScreen(d, ctx)) {
      shapes = this.each(d, () => tool(d.tool)?.geometry(d, ctx).filter(drawable), []);
    }
    this.cache.set(d.id, { d, active, shapes });
    return shapes;
  }

  /** One broken drawing must not take the others, or the bars, off the chart. */
  private each<T>(d: Drawing, fn: () => T | undefined, without: T): T {
    try {
      return fn() ?? without;
    } catch (err) {
      this.src.fail?.(d, err);
      return without;
    }
  }

  private paint(g: Surface, which: (d: Drawing) => boolean): void {
    for (const d of this.src.drawings(this.pane)) if (which(d)) this.each(d, () => drawShapes(g, this.shapes(d)), undefined);
  }

  private paintTop(g: Surface): void {
    const ctx = this.activeCtx;
    if (!ctx) return;
    const look = { bg: ctx.bgColor, color: BLUE, size: this.touch ? TOUCH_HANDLE - 2 : HANDLE - 0.5 };
    for (const d of this.src.drawings(this.pane)) {
      if (!this.src.isActive(d.id) || d.pane !== this.pane) continue;
      drawHandles(g, this.each(d, () => handlesOf(d, ctx), []), { ...look, soft: !this.src.isSelected(d.id) });
    }
    const over = this.src.overlay(this.pane, ctx);
    drawShapes(g, over.shapes.filter(drawable));
    drawHandles(g, over.handles, look);
  }

  /** Topmost drawing at a place in the pane; grips of selected ones first. */
  hit(p: Pt, touch: boolean): LayerHit | null {
    const ctx = this.context();
    if (!ctx) return null;
    const list = this.src.drawings(this.pane);
    const near = touch ? 22 : HANDLE + 4;
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i];
      if (!this.src.isSelected(d.id) || d.pane !== this.pane) continue;
      let best: { h: Handle; r: number } | null = null;
      for (const h of this.grips(d)) {
        const r = Math.hypot(h.x - p.x, h.y - p.y);
        if (r <= near && (!best || r < best.r)) best = { h, r };
      }
      if (best) return { d, handle: best.h, dist: best.r };
    }
    const o = { w: ctx.w, h: ctx.h, measure: ctx.measure, tolerance: touch ? TOUCH_TOLERANCE : TOLERANCE };
    let filled: LayerHit | null = null;
    for (let i = list.length - 1; i >= 0; i--) {
      const hit = this.each(list[i], () => hitShapes(this.shapes(list[i]), p, o), null);
      if (!hit) continue;
      if (!hit.fill) return { d: list[i], ...hit };
      // A line inside a large filled box must stay reachable, so fillings only count when nothing else does.
      filled ??= { d: list[i], ...hit };
    }
    return filled;
  }

  inRect(a: Pt, b: Pt): string[] {
    const ctx = this.context();
    if (!ctx) return [];
    return this.src
      .drawings(this.pane)
      .filter((d) => d.pane === this.pane && this.each(d, () => touchesRect(this.shapes(d), a, b, ctx), false))
      .map((d) => d.id);
  }

  // --- Axes -------------------------------------------------------------------------

  private prices: { key: string; list: ISeriesPrimitiveAxisView[] } = { key: '', list: [] };
  /** The same list as long as the labels are the same: the chart keeps in it where it moved them so that none covers another. */
  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const all = new Map<string, { price: number; color: string }>();
    const ctx = this.context();
    if (!ctx) return [];
    for (const d of this.src.drawings(this.pane)) {
      if (d.pane !== this.pane) continue;
      const def = tool(d.tool);
      const marks = this.each(d, () => def?.axisPrices?.(d, ctx), []);
      const own = new Set(marks.map((m) => m.price));
      if (this.src.isSelected(d.id) && !def?.screen && !def?.quietAxis && d.points.length <= 8) {
        // Two legs of an option may have the same strike.
        for (const p of new Set(d.points.map((x) => x.p))) if (!own.has(p)) marks.push({ price: p, color: BLUE });
      }
      for (const m of marks) {
        // Labels out of sight would push the others aside.
        const y = ctx.y(m.price);
        if (y > -LABEL && y < ctx.h + LABEL) all.set(`${m.price} ${m.color}`, m);
      }
    }
    const aim = this.src.aimed?.(this.pane);
    if (aim) all.set(`${aim.p} ${AIM}`, { price: aim.p, color: AIM });
    const key = Array.from(all.keys()).join('|');
    if (key !== this.prices.key) {
      const list = Array.from(all.values(), (m) => axisLabel(() => this.ctx?.y(m.price) ?? NaN, () => axisPrice(this.src.c, this.pane, m.price) ?? this.ctx?.price(m.price) ?? '', m.color));
      this.prices = { key, list };
    }
    return this.prices.list;
  }

  timeAxisViews = (): readonly ISeriesPrimitiveAxisView[] => this.times().map((l) => axisLabel(() => l.x, () => l.text, l.color));

  /** Labels on the time axis for all points in sight, beside each other where they would cover each other */
  private times(): Array<{ x: number; w: number; text: string; color: string }> {
    const ctx = this.context();
    if (!ctx) return [];
    const { fontSize } = this.src.c.settings.get().canvas;
    const all = new Map<string, { x: number; w: number; text: string; color: string }>();
    const add = (time: number, color: string): void => {
      const x = ctx.x(time);
      if (!(x >= 0 && x <= ctx.w)) return;
      const text = this.src.c.formatTime(time);
      all.set(`${text} ${color}`, { x, w: labelWidth(ctx.measure(text, `${fontSize}px ${FONT}`), fontSize), text, color });
    };
    const aim = this.src.aimed?.(this.pane);
    if (aim) add(aim.t, AIM);
    for (const d of this.src.drawings(this.pane)) {
      if (d.pane !== this.pane) continue;
      const def = tool(d.tool);
      const marks = this.each(d, () => def?.axisTimes?.(d), []);
      const own = new Set(marks.map((m) => m.time));
      if (this.src.isSelected(d.id) && !def?.screen && d.points.length <= 8) {
        for (const { t } of d.points) if (!own.has(t)) marks.push({ time: t, color: BLUE });
      }
      for (const m of marks) add(m.time, m.color);
    }
    const list = Array.from(all.values());
    const at = spread(list.map((l) => l.x), list.map((l) => l.w), ctx.w);
    return list.map((l, i) => ({ ...l, x: at[i] }));
  }

  /** The price range of what is selected, as a band on the axis. */
  priceAxisPaneViews = (): readonly IPrimitivePaneView[] => [this.axisBand('price')];
  timeAxisPaneViews = (): readonly IPrimitivePaneView[] => [this.beside, this.axisBand('time')];
  /** The names of days and months are no labels and stay where they are. */
  private readonly beside: IPrimitivePaneView = {
    zOrder: () => 'normal',
    renderer: () => ({
      draw: (target) => {
        const labels = this.times();
        if (labels.length > 0 && this.ctx) target.useMediaCoordinateSpace((s) => fadeBeside(s.context, labels, this.src.c.settings.get().canvas.fontSize, this.src.c.settings.get().canvas.color || this.ctx?.bgColor || '#000'));
      },
    }),
  };

  private axisBand(axis: 'price' | 'time'): IPrimitivePaneView {
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => {
        const ctx = this.ctx;
        const sel = this.src.drawings(this.pane).filter((d) => this.src.isSelected(d.id) && !tool(d.tool)?.screen && d.pane === this.pane);
        if (!ctx || sel.length === 0) return;
        let [a, b] = [Infinity, -Infinity];
        for (const d of sel) {
          const s = spanOfPoints(d.points);
          const ends = axis === 'price' ? [ctx.y(s.p0), ctx.y(s.p1)] : [ctx.x(s.t0), ctx.x(s.t1)];
          a = Math.min(a, ...ends);
          b = Math.max(b, ...ends);
        }
        if (!(b - a >= 1)) return;
        target.useBitmapCoordinateSpace((s) => {
          s.context.fillStyle = withAlpha(BLUE, 0.18);
          if (axis === 'price') s.context.fillRect(0, a * s.verticalPixelRatio, s.bitmapSize.width, (b - a) * s.verticalPixelRatio);
          else s.context.fillRect(a * s.horizontalPixelRatio, 0, (b - a) * s.horizontalPixelRatio, s.bitmapSize.height);
        });
      },
    };
    // On the time axis over what makes room for the labels, which would interrupt it.
    return { zOrder: () => (axis === 'price' ? 'bottom' : 'normal'), renderer: () => renderer };
  }
}
