import type { ChartData } from './data';
import type { Beyond } from './openings';

/** Pixel position of integer logical indices; Lightweight Charts answers nothing in between. */
export interface AxisScale {
  /** x of logical index 0 and the distance between bars, or null without data */
  scale(): { x0: number; spacing: number } | null;
}

/**
 * Unix seconds (source time) ⇄ logical index ⇄ x. Between bars it interpolates,
 * outside the loaded bars it goes on with the openings of the market, or, where
 * those are not known, with their usual spacing, so anchors in the future or
 * from another interval have a place.
 */
export class TimeMap {
  private median: { bars: unknown; n: number; v: number } | null = null;
  /** Set by what draws outside of the bars; the first picture does without */
  beyond: Beyond | null = null;

  constructor(
    private readonly data: ChartData,
    private readonly axis: AxisScale,
    /** Used while fewer than two bars are loaded */
    private readonly nominal: () => number,
  ) {}

  /** Median distance of the last bars: sessions gaps and weekends do not count. */
  spacing(): number {
    const { bars } = this.data;
    const n = bars.length;
    if (this.median?.bars === bars && this.median.n === n) return this.median.v;
    const diffs: number[] = [];
    for (let i = Math.max(1, n - 60); i < n; i++) {
      const d = bars[i].srcFrom - bars[i - 1].srcFrom;
      if (d > 0) diffs.push(d);
    }
    diffs.sort((a, b) => a - b);
    const v = diffs.length > 0 ? diffs[diffs.length >> 1] : this.nominal();
    this.median = { bars, n, v };
    return v;
  }

  timeToLogical(sec: number): number | null {
    const { bars } = this.data;
    const n = bars.length;
    if (n === 0) return null;
    const i = this.data.indexAt(sec);
    const from = (bar: number): number => this.beyond?.from(bar, sec) ?? (sec - bar) / this.spacing();
    if (i < 0) return Math.min(0, from(bars[0].time));
    if (i === n - 1) return i + Math.max(0, from(bars[i].time));
    const span = bars[i + 1].time - bars[i].time;
    return i + (sec - bars[i].time) / span;
  }

  logicalToTime(logical: number): number | null {
    const { bars } = this.data;
    const n = bars.length;
    if (n === 0) return null;
    if (logical <= 0 || logical >= n - 1) {
      const [bar, by] = logical <= 0 ? [bars[0].time, logical] : [bars[n - 1].time, logical - n + 1];
      return Math.round((by === 0 ? bar : this.beyond?.after(bar, by)) ?? bar + by * this.spacing());
    }
    const i = Math.floor(logical);
    return Math.round(bars[i].time + (logical - i) * (bars[i + 1].time - bars[i].time));
  }

  /** For those who place thousands of bars in a frame: x = x0 + logical * spacing */
  scale = (): ReturnType<AxisScale['scale']> => this.axis.scale();

  logicalToX(logical: number): number | null {
    const s = this.axis.scale();
    return s ? s.x0 + logical * s.spacing : null;
  }

  xToLogical(x: number): number | null {
    const s = this.axis.scale();
    return s ? (x - s.x0) / s.spacing : null;
  }

  timeToX(sec: number): number | null {
    const l = this.timeToLogical(sec);
    return l === null ? null : this.logicalToX(l);
  }

  xToTime(x: number): number | null {
    const l = this.xToLogical(x);
    return l === null ? null : this.logicalToTime(l);
  }

  /** Time of the bar nearest to x; positions beyond the last bar keep whole steps too. */
  snapX(x: number): { logical: number; time: number } | null {
    const l = this.xToLogical(x);
    if (l === null) return null;
    const logical = Math.round(l);
    const bar = this.data.bars[logical];
    const time = bar ? bar.srcFrom : this.logicalToTime(logical);
    return time === null ? null : { logical, time };
  }

  /** Source time to print for a time Lightweight Charts asks a label for. */
  label(axisTime: number): number {
    const i = this.data.indexOfAxis(axisTime);
    if (i !== undefined) return this.data.bars[i].srcFrom;
    const last = this.data.length - 1;
    return last >= 0 ? axisTime - (this.data.axis[last] - this.data.bars[last].time) : axisTime;
  }

  /** Axis time for a logical index at or after the last bar. */
  futureAxisTime(logical: number): number {
    const last = this.data.length - 1;
    return this.data.axis[last] + Math.round((logical - last) * this.spacing());
  }
}
