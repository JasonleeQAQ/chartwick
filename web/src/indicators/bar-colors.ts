import type { ColorRuns, IndicatorRunResult } from '../net/types';
import { sourceIndex } from './data';

/** Colour of the bar opening at t by the scripts' barcolor() calls; a later script and a later call win. */
export function barColors(results: readonly IndicatorRunResult[]): ((t: number) => string | undefined) | null {
  const layers = results
    .flatMap((r) => r.barcolors ?? [])
    .filter((b) => b.runs.length > 0)
    .map((b: ColorRuns) => ({ starts: b.runs.map((r) => r.t1), runs: b.runs }));
  if (layers.length === 0) return null;
  return (t) => {
    for (let i = layers.length - 1; i >= 0; i--) {
      const r = layers[i].runs[sourceIndex(layers[i].starts, t)];
      if (r && t <= r.t2) return r.c;
    }
    return undefined;
  };
}
