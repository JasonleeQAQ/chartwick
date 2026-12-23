import { readInterval, wallClock, type Zone } from '../../core/time';
import type { Bar } from '../../net/types';

/** Says which bars of two markets belong together; bigger is later. */
export type BarKey = (sec: number) => number;

const DAY = 86_400_000;

/**
 * Minutes and hours match by their opening time, days and longer by the calendar date, which
 * each market counts in its own zone. A bar goes with the last one of the other market whose
 * key is less than `reach` before its own (hours of a stock begin on the half hour, a coin's do not).
 */
export function barKeys(tf: string, zone: Zone): { key: BarKey; reach: number } {
  const iv = readInterval(tf);
  const n = iv?.n ?? 1;
  const days: BarKey = (sec) => Math.floor(wallClock(sec, zone).getTime() / DAY);
  switch (iv?.unit) {
    case 's':
      return { key: (sec) => sec, reach: n };
    case 'm':
      return { key: (sec) => sec, reach: n * 60 };
    case 'h':
      return { key: (sec) => sec, reach: n * 3600 };
    case 'W':
      // 1 January 1970 was a Thursday; weeks begin on Monday.
      return { key: (sec) => Math.floor((days(sec) + 3) / 7), reach: n };
    case 'M':
      return {
        key: (sec) => {
          const d = wallClock(sec, zone);
          return d.getUTCFullYear() * 12 + d.getUTCMonth();
        },
        reach: n,
      };
    default:
      return { key: days, reach: n };
  }
}

/** Bars of another market, found by the bars of the chart's. */
export class AlignedBars {
  private bars: Bar[] = [];
  private keys: number[] = [];
  private own: BarKey = (sec) => sec;
  private chart: BarKey = (sec) => sec;
  private reach = 1;

  setZones(tf: string, chartZone: Zone, ownZone: Zone): void {
    const own = barKeys(tf, ownZone);
    this.own = own.key;
    this.reach = own.reach;
    this.chart = barKeys(tf, chartZone).key;
    this.keys = this.bars.map((b) => this.own(b.time));
  }

  get length(): number {
    return this.bars.length;
  }

  get first(): Bar | undefined {
    return this.bars[0];
  }

  get last(): Bar | undefined {
    return this.bars.at(-1);
  }

  clear(): void {
    this.bars = [];
    this.keys = [];
  }

  /** Bars from any page; of two with one time the new one counts. */
  merge(add: readonly Bar[]): void {
    if (add.length === 0) return;
    const last = this.last;
    if (last && add[0].time > last.time) this.bars = this.bars.concat(add);
    else {
      const map = new Map(this.bars.map((b) => [b.time, b]));
      for (const b of add) map.set(b.time, b);
      this.bars = Array.from(map.values()).sort((a, b) => a.time - b.time);
    }
    this.keys = this.bars.map((b) => this.own(b.time));
  }

  /** A live bar: it replaces the last one or follows it. */
  push(b: Bar): boolean {
    const last = this.last;
    if (!last || b.time < last.time) return false;
    if (b.time === last.time) this.bars[this.bars.length - 1] = b;
    else {
      this.bars.push(b);
      this.keys.push(this.own(b.time));
    }
    return true;
  }

  /** Index of the bar that goes with the chart's bar at `sec`, or -1. */
  indexFor(sec: number): number {
    const want = this.chart(sec);
    let lo = 0;
    let hi = this.keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.keys[mid] <= want) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && this.keys[lo - 1] > want - this.reach ? lo - 1 : -1;
  }

  at = (i: number): Bar | undefined => this.bars[i];
  for = (sec: number): Bar | undefined => this.bars[this.indexFor(sec)];
}
