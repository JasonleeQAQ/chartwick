import type { UTCTimestamp } from 'lightweight-charts';
import type { PlotResult } from '../net/types';
import { sourceIndex, type Placement, type SeriesPoint } from './data';

/**
 * Series data of one plot for the display bars from `from` on. Gaps (null, or a colour
 * of null) become whitespace, per-bar colours are attached, and a plot offset moves
 * values by whole bars, also into the space after the last bar.
 */
export function plotPoints(
  times: readonly number[],
  plot: PlotResult,
  histogram: boolean,
  place: Placement,
  from = 0,
): SeriesPoint[] {
  const out: SeriesPoint[] = [];
  const n = Math.min(times.length, plot.values.length);
  const offset = plot.offset ?? 0;
  const end = place.length + Math.max(0, offset);
  if (n === 0 || place.length === 0) return out;
  // Values are counted from the last display bar, whose source index is found once and then walked back or forth.
  let k = sourceIndex(times, place.source(Math.min(from, place.length - 1)));
  for (let i = from; i < end; i++) {
    let v: number;
    if (i < place.length) {
      const t = place.source(i);
      while (k + 1 < times.length && times[k + 1] <= t) k++;
      // Older than the first value, or a live bar whose value has not arrived yet.
      if (k < 0 || times[k] !== t) continue;
      v = k - offset;
    } else {
      v = k + (i - place.length + 1) - offset;
    }
    const time = place.axis(i) as UTCTimestamp;
    const value = v >= 0 && v < n ? plot.values[v] : null;
    const color = plot.colors?.[v];
    if (value === null || value === undefined || !Number.isFinite(value) || (plot.colors && color === null)) {
      out.push({ time });
    } else if (color || (histogram && plot.color)) {
      out.push({ time, value, color: color || plot.color });
    } else {
      out.push({ time, value });
    }
  }
  return out;
}
