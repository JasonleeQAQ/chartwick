/**
 * Anchored VWAP with volume-weighted deviation; after OpenBar's avwap.go (MIT).
 *
 * Choices: where no bar since the anchor has volume every bar counts the same (an average of
 * time); a bar without volume among others that have some keeps the values before it.
 */
import { sourceValue } from '../../ui/options';
import type { ProfileBar } from './engine';

export interface AvwapOptions {
  /** Default hlc3 */
  source?: string;
}

export interface AvwapPoint {
  time: number;
  value: number;
  /** Standard deviation of the price around the VWAP, weighted by volume */
  dev: number;
}

export interface Avwap {
  /** Index of the first bar at or after the anchor; -1 when there is none */
  start: number;
  points: AvwapPoint[];
  /** No volume: this is an average over time */
  timeOnly: boolean;
}

export function computeAvwap(bars: readonly ProfileBar[], anchorTime: number, o: AvwapOptions = {}): Avwap {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time < anchorTime) lo = mid + 1;
    else hi = mid;
  }
  if (lo >= bars.length) return { start: -1, points: [], timeOnly: false };
  let timeOnly = true;
  for (let i = lo; i < bars.length && timeOnly; i++) timeOnly = !(bars[i].volume > 0);
  const points: AvwapPoint[] = [];
  let weight = 0;
  let mean = 0;
  let m2 = 0;
  for (let i = lo; i < bars.length; i++) {
    const b = bars[i];
    const price = sourceValue(b, o.source ?? 'hlc3');
    const w = timeOnly ? 1 : Math.max(0, b.volume || 0);
    if (w > 0) {
      weight += w;
      const d = price - mean;
      mean += (w / weight) * d;
      m2 += w * d * (price - mean);
    }
    const known = weight > 0;
    points.push({ time: b.time, value: known ? mean : price, dev: known ? Math.sqrt(Math.max(0, m2 / weight)) : 0 });
  }
  return { start: lo, points, timeOnly };
}

/** Price of a band: `times` standard deviations, or per cent of the VWAP, above (+) or below (−). */
export const avwapBand = (p: AvwapPoint, times: number, mode: 'stdev' | 'percent' = 'stdev'): number =>
  mode === 'stdev' ? p.value + times * p.dev : p.value * (1 + times / 100);
