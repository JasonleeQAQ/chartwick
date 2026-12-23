import type {
  CustomData,
  ICustomSeriesPaneView,
  SeriesDefinition,
  SeriesPartialOptionsMap,
  SeriesType,
  UTCTimestamp,
} from 'lightweight-charts';
import type { ChartController } from '../controller';
import type { AnySeries, MainSeriesHandle } from './registry';

type Point = { time: UTCTimestamp } & Record<string, unknown>;

export interface SeriesPlan<T extends SeriesType> {
  series: SeriesDefinition<T> | { custom: ICustomSeriesPaneView };
  /** Look of the series; asked for again after each settings change */
  look(): SeriesPartialOptionsMap[T];
  /** Values of display bar i; the time is filled in */
  point(i: number): Record<string, unknown>;
  /** The points themselves carry colours from the settings */
  colorsInData?: boolean;
  onRange?(series: AnySeries): void;
}

/** Most chart types are one series fed from the display bars. */
export function seriesHandle<T extends SeriesType>(
  c: ChartController,
  plan: SeriesPlan<T>,
): MainSeriesHandle {
  const options = (): SeriesPartialOptionsMap[T] => ({ ...c.seriesOptions(), ...plan.look() });
  const series = (
    'custom' in plan.series
      ? c.lwc.addCustomSeries(plan.series.custom as ICustomSeriesPaneView<never, CustomData<never>>, options() as never, 0)
      : c.lwc.addSeries(plan.series, options(), 0)
  ) as unknown as AnySeries;
  const at = (i: number): Point => {
    const color = c.barColor?.(i);
    const own = color ? { color, borderColor: color, wickColor: color, lineColor: color } : undefined;
    return { time: c.data.axis[i] as UTCTimestamp, ...plan.point(i), ...own } as Point;
  };
  /** Times the series has */
  let times: number[] = [];

  const setData = (): void => {
    times = c.data.axis.slice();
    series.setData(times.map((_, i) => at(i)) as never);
    plan.onRange?.(series);
  };
  return {
    series,
    extra: [],
    setData,
    update: (from) => {
      const n = c.data.length;
      const count = times.length;
      // Updating in place is for the tail only; many changes need all data.
      if (n === 0 || count - from > 50 || n - from > 200) return setData();
      for (let i = from; i < Math.min(n, count); i++) if (times[i] !== c.data.axis[i]) return setData();
      // Bricks of the open bar can go again.
      if (n < count) {
        series.pop(count - n);
        times.length = n;
      }
      for (let i = from; i < n; i++) {
        series.update(at(i) as never, i < times.length - 1);
        times[i] = c.data.axis[i];
      }
      plan.onRange?.(series);
    },
    restyle: () => {
      series.applyOptions(options() as never);
      if (plan.colorsInData) setData();
    },
    onRange: plan.onRange ? () => plan.onRange?.(series) : undefined,
    destroy: () => c.lwc.removeSeries(series),
  };
}

/** Is bar i drawn in the up colour? */
export function isUp(c: ChartController, i: number): boolean {
  const b = c.data.bars[i];
  if (b.up !== undefined) return b.up;
  if (c.settings.get().symbol.prevClose && i > 0) return b.close >= c.data.bars[i - 1].close;
  return b.close >= b.open;
}

export const NONE = 'rgba(0, 0, 0, 0)';
