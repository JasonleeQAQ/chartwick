import type {
  CustomData,
  CustomSeriesPricePlotValues,
  ICustomSeriesPaneRenderer,
  ICustomSeriesPaneView,
  PaneRendererCustomData,
  PriceToCoordinateConverter,
  Time,
} from 'lightweight-charts';

export interface OhlcPoint extends CustomData<Time> {
  open: number;
  high: number;
  low: number;
  close: number;
  /** Newest price, where it is not the close: the price line and its label show it */
  last?: number;
  /** Room above and below for marks around a price */
  pad?: number;
}

export interface DrawScope {
  ctx: CanvasRenderingContext2D;
  /** Pixel ratios; coordinates below are CSS pixels and must be multiplied */
  hpr: number;
  vpr: number;
  y(price: number): number;
  spacing: number;
  /** Height of the pane in bitmap pixels */
  height: number;
}

export type VisiblePoint<P extends OhlcPoint = OhlcPoint> = P & { x: number };

/** A custom series that draws bars with open, high, low and close by itself. */
export function ohlcView<P extends OhlcPoint = OhlcPoint>(
  draw: (points: Array<VisiblePoint<P>>, s: DrawScope) => void,
): ICustomSeriesPaneView<Time, P> {
  let data: PaneRendererCustomData<Time, P> | null = null;
  const renderer: ICustomSeriesPaneRenderer = {
    draw: (target, priceToY: PriceToCoordinateConverter) => {
      const range = data?.visibleRange;
      if (!data || !range) return;
      const points: Array<VisiblePoint<P>> = [];
      for (let i = Math.max(0, range.from); i < Math.min(data.bars.length, range.to); i++) {
        const b = data.bars[i];
        points.push({ ...b.originalData, x: b.x });
      }
      const spacing = data.barSpacing;
      target.useBitmapCoordinateSpace((scope) => {
        draw(points, {
          ctx: scope.context,
          hpr: scope.horizontalPixelRatio,
          vpr: scope.verticalPixelRatio,
          y: (p) => priceToY(p) ?? 0,
          spacing,
          height: scope.bitmapSize.height,
        });
      });
    },
  };
  return {
    renderer: () => renderer,
    update: (d) => {
      data = d;
    },
    priceValueBuilder: (p): CustomSeriesPricePlotValues => [
      p.high + (p.pad ?? 0),
      p.low - (p.pad ?? 0),
      p.last ?? p.close,
    ],
    isWhitespace: (p): p is never => (p as Partial<P>).close === undefined,
    defaultOptions: () => ({ color: '#2962ff' }) as never,
  };
}
