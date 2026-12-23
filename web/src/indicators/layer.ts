import type { IPrimitivePaneView, ISeriesPrimitive, Time } from 'lightweight-charts';
import type { ChartController } from '../chart/controller';
import type { AnySeries } from '../chart/types/registry';
import type { IndicatorRunResult } from '../net/types';
import { sourceIndex } from './data';
import type { Place, Scope, TipArea } from './draw/place';

export type LayerOrder = 'bottom' | 'normal' | 'top';
export type LayerPaint = (s: Scope, p: Place, res: IndicatorRunResult, tips: TipArea[]) => void;

/** How far, in pixels, a text may reach away from its bar */
const REACH = 400;

/** Places of source times among the bars, asked for thousands of times a frame. A live bar is put in or added at the end of the same list; every other change makes a new list. */
const places = new WeakMap<object, Map<number, number>>();

function indexOf(data: Pick<ChartController['data'], 'bars' | 'indexOfSource'>, t: number): number | undefined {
  let known = places.get(data.bars);
  if (!known) places.set(data.bars, (known = new Map()));
  let i = known.get(t);
  if (i !== undefined) return i;
  i = data.indexOfSource(t);
  if (i !== undefined) known.set(t, i);
  return i;
}

/** The same as data.indexOfSource. Painters go through the bars in order, so the next one asked for is mostly the one after the last. */
export function finder(data: Pick<ChartController['data'], 'bars' | 'indexOfSource'>): (t: number) => number | undefined {
  const { bars } = data;
  let near = 0;
  return (t) => {
    for (let i = near; i < near + 2 && i < bars.length; i++) {
      if (bars[i].srcFrom <= t && t <= bars[i].srcTo && !(bars[i + 1]?.srcFrom <= t)) return (near = i);
    }
    const i = indexOf(data, t);
    if (i !== undefined) near = i;
    return i;
  };
}

/** One sheet of an indicator's drawings, on the price scale of the series it is attached to. */
export class Layer implements ISeriesPrimitive<Time> {
  /** Null while there is nothing to paint */
  result: IndicatorRunResult | null = null;
  /** Texts for the pointer, in canvas pixels, of the last drawing */
  private tips: TipArea[] = [];
  private ratio: [number, number] = [1, 1];
  private redraw: (() => void) | null = null;
  private series: AnySeries | null = null;
  private readonly views: readonly IPrimitivePaneView[];

  constructor(
    private readonly c: ChartController,
    order: LayerOrder,
    private readonly paint: LayerPaint,
  ) {
    this.views = [{ zOrder: () => order, renderer: () => ({ draw: (target) => target.useBitmapCoordinateSpace((x) => this.draw({ ctx: x.context, hpr: x.horizontalPixelRatio, vpr: x.verticalPixelRatio, width: x.bitmapSize.width, height: x.bitmapSize.height })) }) }];
  }

  attachTo(series: AnySeries | null): void {
    if (series === this.series) return;
    this.series?.detachPrimitive(this);
    this.series = series;
    series?.attachPrimitive(this);
  }

  /** The series is gone, and with it what was attached. */
  orphan(): void {
    this.series = null;
    this.redraw = null;
  }

  attached(p: { requestUpdate: () => void }): void {
    this.redraw = p.requestUpdate;
  }

  detached(): void {
    this.redraw = null;
  }

  show(result: IndicatorRunResult | null): void {
    if (!result && !this.result) return;
    this.result = result;
    if (!result) this.tips = [];
    this.redraw?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.result ? this.views : [];
  }

  /** Tooltip of the topmost thing at a place of the pane, in CSS pixels; '' without one, null when nothing is there. */
  tipAt(x: number, y: number): string | null {
    const [px, py] = [x * this.ratio[0], y * this.ratio[1]];
    for (let i = this.tips.length - 1; i >= 0; i--) {
      const a = this.tips[i];
      if (px >= a.left && px <= a.right && py >= a.top && py <= a.bottom) return a.text;
    }
    return null;
  }

  private draw(s: Scope): void {
    const res = this.result;
    const place = res && this.place(res);
    this.tips = [];
    this.ratio = [s.hpr, s.vpr];
    if (!res || !place) return;
    s.ctx.save();
    this.paint(s, place, res, this.tips);
    s.ctx.restore();
  }

  private place(res: IndicatorRunResult): Place | null {
    const { data, time } = this.c;
    const { series } = this;
    if (data.length === 0 || !series) return null;
    const vis = this.c.visibleBars();
    const first = data.bars[Math.max(0, vis.from - 1)];
    const last = data.bars[Math.min(data.length - 1, vis.to + 1)];
    if (!first || !last) return null;
    const spacing = this.c.lwc.timeScale().options().barSpacing;
    const margin = Math.ceil(REACH / spacing) + 1;
    const scale = time.scale();
    const find = finder(data);
    const low = vis.from > margin ? data.bars[vis.from - margin].srcFrom : -Infinity;
    const high = data.bars[vis.to + margin]?.srcTo ?? Infinity;
    return {
      from: Math.max(0, sourceIndex(res.t, first.srcFrom)),
      to: sourceIndex(res.t, last.srcTo) + 1,
      spacing,
      inSight: (t1, t2) => Math.max(t1, t2) >= low && Math.min(t1, t2) <= high,
      timeToX: (t, dx = 0) => {
        const l = find(t) ?? time.timeToLogical(t);
        return l === null || !scale ? null : scale.x0 + (l + dx) * scale.spacing;
      },
      priceToY: (p) => (Number.isFinite(p) ? series.priceToCoordinate(p) : null),
      barByTime: (t) => {
        const i = find(t);
        return i === undefined ? undefined : data.bars[i];
      },
    };
  }
}
