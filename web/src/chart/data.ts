import { Emitter } from '../core/events';
import type { Bar } from '../net/types';

/** What the chart draws at one logical index: a source bar, or one a transform built. */
export interface DisplayBar extends Bar {
  /** `time` is the source time, plus a few seconds when one source bar made several of these. */
  srcFrom: number;
  /** Last source bar that went into this one */
  srcTo: number;
  /** Direction for types where it is not close >= open */
  up?: boolean;
  /** Still forming: where the next element would be if the price stayed here */
  ghost?: boolean;
  /** Newest price, where it is not the close (Kagi, point & figure) */
  last?: number;
}

export interface TransformContext {
  tickSize: number;
  /** Average true range of the last n source bars */
  atr(n: number): number;
  /** Bars of another market or with other options: box sizes may be chosen anew. False: keep them, so nothing repaints. */
  fresh: boolean;
  /** Same number = same trading day (same month for daily and longer bars) */
  session(sec: number): number;
}

export interface Transform {
  (src: readonly Bar[], ctx: TransformContext): DisplayBar[];
  /** What the bars were built with ('1.25'), for the legend */
  detail?(): string;
  /** So many bars at the beginning are the same objects as in the answer before */
  kept?(): number;
}

export type DataReason = 'load' | 'older' | 'newer' | 'live' | 'type' | 'replay';

export interface DataChange {
  reason: DataReason;
  /** First display index whose bar differs from before; everything after it may differ too. */
  from: number;
  /** Bars put in front of the old first one; less than none when the oldest were let go */
  prepended: number;
}

export interface LoadInfo {
  /** Older bars exist on the server */
  more: boolean;
  /** This is a window in the past: newer bars exist, live bars do not connect to it */
  hasNewer?: boolean;
}

const sameBar = (a: DisplayBar, b: DisplayBar): boolean =>
  a === b ||
  (a.time === b.time &&
  a.close === b.close &&
  a.high === b.high &&
  a.low === b.low &&
  a.open === b.open &&
  a.volume === b.volume &&
  a.srcTo === b.srcTo &&
  a.up === b.up &&
  a.ghost === b.ghost &&
  a.last === b.last);

const sameValues = (a: DisplayBar, b: DisplayBar | undefined): boolean =>
  b !== undefined && a.open === b.open && a.close === b.close && a.srcTo === b.srcTo;

/**
 * The bars of one chart. `source` is what the server sent; `bars` is what is shown
 * after the chart type's transform. Logical index = index in `bars`.
 */
export class ChartData {
  readonly events = new Emitter<{ change: DataChange }>();
  /** Times handed to Lightweight Charts, one per display bar, strictly ascending. */
  axis: number[] = [];
  bars: DisplayBar[] = [];
  more = false;
  hasNewer = false;

  private source: Bar[] = [];
  private transform: Transform | null = null;
  private cutoff: number | null = null;
  private shift: (sec: number) => number = () => 0;
  private tick = 0.01;

  get length(): number {
    return this.bars.length;
  }

  get last(): DisplayBar | undefined {
    return this.bars.at(-1);
  }

  sourceBars(): readonly Bar[] {
    return this.source;
  }

  /** All loaded source bars. Live bars change this array in place. */
  allSourceBars(): readonly Bar[] {
    return this.source;
  }

  /** The present of a replay: nothing from this time on is in here. */
  get cutoffTime(): number | null {
    return this.cutoff;
  }

  /** Trading day of a source time; see TransformContext. */
  sessionOf: (sec: number) => number = (sec) => Math.floor(sec / 86_400);

  /** `again`: the trading days changed too, so build the bars anew in any case. */
  setTickSize(tick: number, again = false): void {
    if (!(tick > 0) || (tick === this.tick && !again)) return;
    this.tick = tick;
    // Boxes are whole ticks.
    if (this.transform && this.source.length > 0) this.rebuild('type', true);
  }

  /** What the transform built the bars with, e.g. the box size. */
  get transformDetail(): string {
    return this.transform?.detail?.() ?? '';
  }

  setAll(bars: readonly Bar[], info: LoadInfo): void {
    this.source = ascending(bars);
    this.more = info.more;
    this.hasNewer = info.hasNewer ?? false;
    this.rebuild('load', true);
  }

  /** Adds an older page; bars that overlap the loaded ones are ignored. */
  prepend(older: readonly Bar[], more: boolean): number {
    this.more = more;
    const first = this.source[0]?.time ?? Infinity;
    const add = ascending(older).filter((b) => b.time < first);
    if (add.length === 0) return 0;
    this.source = add.concat(this.source);
    return this.rebuild('older', true);
  }

  /** Lets the n oldest bars go: they can be had again like any older ones. */
  trim(n: number): void {
    if (n <= 0 || n >= this.source.length) return;
    this.source = this.source.slice(n);
    this.more = true;
    this.rebuild('older', true);
  }

  /** Adds a newer page, or refreshes the tail after a break in the connection. */
  append(newer: readonly Bar[], hasNewer = false): void {
    this.hasNewer = hasNewer;
    const add = ascending(newer);
    if (add.length === 0) return;
    this.source = this.source.slice(0, countUntil(this.source, add[0].time - 1)).concat(add);
    this.rebuild('newer', false);
  }

  /** A bar from the socket. False when it does not belong here (stale, or a window in the past). */
  applyLive(bar: Bar): boolean {
    const n = this.source.length;
    if (n === 0 || this.hasNewer || (this.cutoff !== null && bar.time >= this.cutoff)) return false;
    const last = this.source[n - 1];
    if (bar.time < last.time || !Number.isFinite(bar.close)) return false;
    // In place: copying a long history with every tick would cost more than the rest of the work.
    if (bar.time === last.time) this.source[n - 1] = bar;
    else this.source.push(bar);
    if (!this.transform && this.bars.length > 0) this.liveTail(bar);
    else this.rebuild('live', false);
    return true;
  }

  /**
   * Makes `sec` the present: bars that open then or later go, and none come in. The replay
   * brings the next ones like live bars. null ends it; the bars must then be loaded again.
   */
  setCutoff(sec: number | null): void {
    this.cutoff = sec;
    if (sec === null) return;
    const n = countUntil(this.source, sec - 1);
    if (n === this.source.length) return;
    this.source = this.source.slice(0, n);
    this.hasNewer = false;
    this.rebuild('replay', false);
  }

  /** False when there was and is none, so nothing was rebuilt. */
  setTransform(fn: Transform | null): boolean {
    if (!fn && !this.transform) return false;
    this.transform = fn;
    this.rebuild('type', true);
    return true;
  }

  /** Seconds to add to a source time so that the axis shows the chosen zone's wall clock. */
  setShift(fn: (sec: number) => number): void {
    this.shift = fn;
    this.rebuild('type', true);
  }

  /** Index of the display bar with this axis time. */
  indexOfAxis(t: number): number | undefined {
    let lo = 0;
    let hi = this.axis.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.axis[mid] === t) return mid;
      if (this.axis[mid] < t) lo = mid + 1;
      else hi = mid - 1;
    }
    return undefined;
  }

  /** Last display bar that starts at or before the source time; -1 when all are later. */
  indexAt(sec: number): number {
    return countUntil(this.bars, sec) - 1;
  }

  /** Display bar that holds the source bar at `sec` (the last one, if it made several). */
  indexOfSource(sec: number): number | undefined {
    let i = this.indexAt(sec);
    if (i < 0) return undefined;
    while (i + 1 < this.bars.length && this.bars[i + 1].srcFrom <= sec) i++;
    return this.bars[i].srcTo >= sec ? i : undefined;
  }

  private liveTail(bar: Bar): void {
    const next: DisplayBar = { ...bar, srcFrom: bar.time, srcTo: bar.time };
    const at = this.bars.length - 1;
    if (this.bars[at].time === bar.time) {
      if (sameBar(this.bars[at], next)) return;
      this.bars[at] = next;
      this.events.emit('change', { reason: 'live', from: at, prepended: 0 });
      return;
    }
    this.bars.push(next);
    const t = Math.max(bar.time + this.shift(bar.time), this.axis[at] + 1);
    this.axis.push(t);
    this.events.emit('change', { reason: 'live', from: at + 1, prepended: 0 });
  }

  /** Recomputes the display bars and reports from where on they changed. Returns the number put in front. */
  private rebuild(reason: DataReason, full: boolean): number {
    const old = this.bars;
    const src = this.sourceBars();
    let next: DisplayBar[];
    if (this.transform && src.length > 0) {
      next = this.transform(src, {
        tickSize: this.tick,
        atr: (n) => averageTrueRange(src, n),
        fresh: reason === 'load' || reason === 'type',
        session: this.sessionOf,
      });
    } else {
      next = src.map((b) => ({ ...b, srcFrom: b.time, srcTo: b.time }));
    }
    let from = 0;
    if (!full) {
      const n = Math.min(old.length, next.length);
      from = Math.min(n, this.transform?.kept?.() ?? 0);
      while (from < n && sameBar(old[from], next[from])) from++;
      if (from === next.length && from === old.length) return 0;
    }
    for (let i = Math.max(1, from); i < next.length; i++) {
      if (next[i].time <= next[i - 1].time) next[i].time = next[i - 1].time + 1;
    }
    this.bars = next;
    if (full) this.axis = [];
    else this.axis.length = from;
    for (let i = from; i < next.length; i++) {
      const t = next[i].time + this.shift(next[i].time);
      this.axis.push(i > 0 ? Math.max(t, this.axis[i - 1] + 1) : t);
    }
    let prepended = 0;
    if (reason === 'older' && old.length > 0) {
      // A transform may build the first bars differently with more history; later ones are the same,
      // so what is on screen stays in place when counted from the right.
      const settled = !this.transform || sameValues(old[old.length >> 1], next[next.length - old.length + (old.length >> 1)]);
      const moved = (): number => this.indexAt(old[old.length >> 1].time) - (old.length >> 1);
      prepended = settled ? next.length - old.length : next.length < old.length ? moved() : Math.max(0, moved());
    }
    this.events.emit('change', { reason, from, prepended });
    return prepended;
  }
}

/** How many bars start at or before `sec` (bars ascending by time). */
export function countUntil(bars: ReadonlyArray<{ time: number }>, sec: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time <= sec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Sorted by time without duplicates; the later entry of a duplicate wins. */
function ascending(bars: readonly Bar[]): Bar[] {
  const sorted = bars.every((b, i) => i === 0 || bars[i - 1].time < b.time);
  if (sorted) return bars.slice();
  const map = new Map<number, Bar>();
  for (const b of bars) map.set(b.time, b);
  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

export function averageTrueRange(bars: readonly Bar[], n: number): number {
  const from = Math.max(0, bars.length - n);
  let sum = 0;
  for (let i = from; i < bars.length; i++) {
    const prev = i > 0 ? bars[i - 1].close : bars[i].open;
    sum += Math.max(bars[i].high, prev) - Math.min(bars[i].low, prev);
  }
  const count = bars.length - from;
  return count > 0 ? sum / count : 0;
}
