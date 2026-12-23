import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  PrimitivePaneViewZOrder,
  Time,
} from 'lightweight-charts';
import type { ChartController } from '../chart/controller';
import { contrastText, withAlpha } from '../ui/color';
import type { GeoCtx, VolumeSource } from './context';
import { handlesOf, offScreen, spanOfPoints } from './edit';
import type { Pt } from './geometry';
import { hitShapes, TOLERANCE, TOUCH_TOLERANCE, touchesRect, type ShapeHit } from './hittest';
import type { Drawing } from './model';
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
  /** Visible drawings of the pane, lowest first */
  drawings(pane: string): readonly Drawing[];
  isActive(id: string): boolean;
  isSelected(id: string): boolean;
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
/** Colours of axis labels, by the colour of the drawing; asked for with every frame */
const looks = new Map<string, { text: string; back: string }>();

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
      this.ctx = paneContext(this.src.c, this.pane, view, this.src.volume);
      this.activeCtx = { ...this.ctx, active: true };
      this.cache.clear();
    }
    return this.ctx;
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
      for (const h of this.each(d, () => handlesOf(d, ctx), [])) {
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

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const out: ISeriesPrimitiveAxisView[] = [];
    const ctx = this.context();
    if (!ctx) return out;
    for (const d of this.src.drawings(this.pane)) {
      if (d.pane !== this.pane) continue;
      const def = tool(d.tool);
      const marks = this.each(d, () => def?.axisPrices?.(d), []);
      const own = new Set(marks.map((m) => m.price));
      if (this.src.isSelected(d.id) && !def?.screen && d.points.length <= 8) {
        for (const { p } of d.points) if (!own.has(p)) marks.push({ price: p, color: BLUE });
      }
      for (const m of marks) {
        // Labels out of sight would push the others aside.
        const y = ctx.y(m.price);
        if (y > -LABEL && y < ctx.h + LABEL) out.push(this.label(() => this.ctx?.y(m.price) ?? NaN, () => axisPrice(this.src.c, this.pane, m.price) ?? this.ctx?.price(m.price) ?? '', m.color));
      }
    }
    return out;
  }

  timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const out: ISeriesPrimitiveAxisView[] = [];
    for (const d of this.src.drawings(this.pane)) {
      if (d.pane !== this.pane) continue;
      const def = tool(d.tool);
      const marks = this.each(d, () => def?.axisTimes?.(d), []);
      const own = new Set(marks.map((m) => m.time));
      if (this.src.isSelected(d.id) && !def?.screen && d.points.length <= 8) {
        for (const { t } of d.points) if (!own.has(t)) marks.push({ time: t, color: BLUE });
      }
      for (const m of marks) out.push(this.label(() => this.ctx?.x(m.time) ?? NaN, () => this.src.c.formatTime(m.time), m.color));
    }
    return out;
  }

  private label(coordinate: () => number, value: () => string, color: string): ISeriesPrimitiveAxisView {
    let look = looks.get(color);
    if (!look) looks.set(color, (look = { text: contrastText(color), back: withAlpha(color, 1) }));
    const { text, back } = look;
    return {
      coordinate: () => coordinate(),
      text: value,
      textColor: () => text,
      backColor: () => back,
      visible: () => Number.isFinite(coordinate()),
      tickVisible: () => false,
    };
  }

  /** The price range of what is selected, as a band on the axis. */
  priceAxisPaneViews = (): readonly IPrimitivePaneView[] => [this.axisBand('price')];
  timeAxisPaneViews = (): readonly IPrimitivePaneView[] => [this.axisBand('time')];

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
    return { zOrder: () => 'bottom', renderer: () => renderer };
  }
}
