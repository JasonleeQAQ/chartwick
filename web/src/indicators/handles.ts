import type { IPrimitivePaneView, ISeriesPrimitive, Time } from 'lightweight-charts';
import type { ChartController } from '../chart/controller';
import type { AnySeries } from '../chart/types/registry';
import { PALETTES } from '../chart/theme';

/** Between two marks, in pixels, at least */
const GAP = 90;
const RADIUS = 4;

/** The bars that carry a mark: always the same ones while the chart is moved, and more of them only when they are far apart. */
export function markedBars(from: number, to: number, spacing: number): number[] {
  let step = 1;
  while (step * spacing < GAP) step *= 2;
  const out: number[] = [];
  for (let i = Math.ceil(from / step) * step; i <= to; i += step) out.push(i);
  return out;
}

/** The hollow circles on a curve that is selected. */
export class Handles implements ISeriesPrimitive<Time> {
  private series: AnySeries | null = null;
  private readonly views: readonly IPrimitivePaneView[];

  constructor(
    private readonly c: ChartController,
    /** The price of the curve at a bar, or null where it has none */
    private readonly at: (i: number) => number | null,
  ) {
    this.views = [{ zOrder: () => 'top', renderer: () => ({ draw: (target) => target.useBitmapCoordinateSpace((x) => this.draw(x.context, x.horizontalPixelRatio, x.verticalPixelRatio)) }) }];
  }

  attachTo(series: AnySeries | null): void {
    if (series === this.series) return;
    this.series?.detachPrimitive(this);
    this.series = series;
    series?.attachPrimitive(this);
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  /** Where the marks are, in the pane's pixels */
  places(): Array<{ x: number; y: number }> {
    const scale = this.c.time.scale();
    const { series } = this;
    if (!scale || !series || this.c.data.length === 0) return [];
    const { from, to } = this.c.visibleBars();
    return markedBars(from, to, scale.spacing).flatMap((i) => {
      const v = this.at(i);
      const y = v === null ? null : series.priceToCoordinate(v);
      return y === null ? [] : [{ x: scale.x0 + i * scale.spacing, y }];
    });
  }

  private draw(ctx: CanvasRenderingContext2D, hpr: number, vpr: number): void {
    ctx.save();
    ctx.setLineDash([]);
    ctx.lineWidth = Math.max(1, Math.round(1.5 * hpr));
    ctx.fillStyle = this.c.settings.get().canvas.color || PALETTES[this.c.theme].bg;
    ctx.strokeStyle = '#2962ff';
    for (const { x, y } of this.places()) {
      ctx.beginPath();
      ctx.arc(x * hpr, y * vpr, RADIUS * hpr, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}
