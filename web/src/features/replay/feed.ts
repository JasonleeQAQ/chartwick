import { toBars } from '../../chart/loader';
import { countUntil } from '../../chart/data';
import { intervalSeconds, isIntraday } from '../../core/time';
import type { BarsQuery } from '../../net/api';
import type { Adj, Bar, BarsResponse, Session } from '../../net/types';

export type FetchBars = (symbol: string, tf: string, q: BarsQuery) => Promise<BarsResponse>;

const PAGE = 1000;
/** Fetches more when fewer bars than this lie ahead: at ten a second that is half a minute. */
const LOW = 300;
const MOST_PAGES = 40;

/** Bars of one interval from some time on, fetched ahead of the replay. */
export class BarQueue {
  bars: Bar[] = [];
  /** The source has no later ones */
  done = false;
  private loading: Promise<void> | null = null;
  private failedAt = 0;

  constructor(
    private readonly fetch: FetchBars,
    readonly symbol: string,
    readonly tf: string,
    private readonly session: Session | undefined,
    private readonly now: () => number,
  ) {}

  /** Begins with the bar `time` is in, or with the first at `since`: a bar that `time` lies in is made of all since it opened. */
  async start(time: number, since = time): Promise<void> {
    const { symbol, tf, session } = this;
    const [before, after] = await Promise.all([
      this.fetch(symbol, tf, { before: since, limit: 2, session }),
      this.fetch(symbol, tf, { from: since, limit: PAGE, session }),
    ]);
    this.bars = [];
    this.add(before);
    this.add(after);
    this.done = !after.newer;
    await this.reach(time);
  }

  /** Has all bars up to `time`: a month of minutes, or a weekend of one that never closes, is more than one page. */
  async reach(time: number): Promise<void> {
    for (let i = 0; i < MOST_PAGES && !this.done && (this.bars.at(-1)?.time ?? Infinity) < time; i++) await this.more();
  }

  /** The last bar that is complete at `time`. */
  lastAt(time: number): Bar | undefined {
    let i = countUntil(this.bars, time - 1) - 1;
    while (i >= 0 && this.end(i) > time) i--;
    return this.bars[i];
  }

  /** When the bar opened that is not over at `time`; `time` itself between two bars. */
  opened(time: number): number {
    const i = countUntil(this.bars, time - 1) - 1;
    return i >= 0 && this.end(i) > time ? this.bars[i].time : time;
  }

  private add(res: BarsResponse): number {
    const last = this.bars.at(-1)?.time ?? -Infinity;
    const add = toBars(res).filter((b) => b.time > last);
    this.bars = this.bars.concat(add);
    return add.length;
  }

  /** Makes sure that enough lies ahead of `time`; waits only when there is nothing. What has come since `since` is kept. */
  async ensure(time: number, since = time): Promise<void> {
    const ahead = this.bars.length - countUntil(this.bars, time);
    if (ahead < LOW) {
      const p = this.more();
      if (ahead < 2) await p;
      else p.catch(() => undefined);
    }
    // What is far behind is not needed any more.
    const old = countUntil(this.bars, since) - 50;
    if (old > 2000) this.bars = this.bars.slice(old);
  }

  private more(): Promise<void> {
    if (this.done || Date.now() - this.failedAt < 3000) return Promise.resolve();
    this.loading ??= (async () => {
      try {
        const from = (this.bars.at(-1)?.time ?? 0) + 1;
        const res = await this.fetch(this.symbol, this.tf, { from, limit: PAGE, session: this.session });
        this.done = this.add(res) === 0 || !res.newer;
      } catch (err) {
        this.failedAt = Date.now();
        throw err;
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  /** When bar i is complete. */
  end(i: number): number {
    const b = this.bars[i];
    const next = this.bars[i + 1]?.time ?? Infinity;
    const size = this.tf.endsWith('M') ? 31 * 86_400 * (parseInt(this.tf, 10) || 1) : intervalSeconds(this.tf);
    if (isIntraday(this.tf)) return Math.min(b.time + size, next);
    // Days, weeks and months end where the next one begins: weekends and holidays are no step.
    return Number.isFinite(next) ? next : b.time + size;
  }

  /** First bar that is not complete at `time`; -1 when there is none. */
  next(time: number): number {
    for (let i = Math.max(0, countUntil(this.bars, time) - 1); i < this.bars.length; i++) {
      if (this.end(i) > time) return this.end(i) <= this.now() ? i : -1;
    }
    return -1;
  }
}

/**
 * When the first bar there is opens; null without any. Asked for bars from long before that on, the
 * server gives up on the way, so the beginning is searched from both sides.
 */
export async function firstTime(fetch: FetchBars, symbol: string, tf: string, session: Session | undefined, now: number): Promise<number | null> {
  let lo = 0;
  let hi = now;
  let first: number | null = null;
  // Half of 60 years 24 times is a few minutes.
  for (let i = 0; i < 24 && hi - lo > 60; i++) {
    const to = i === 0 ? now : Math.floor((lo + hi) / 2);
    // Some sources refuse times they have nothing of.
    const res = await fetch(symbol, tf, { to, limit: 500, session }).catch(() => null);
    if (!res || res.t.length === 0) {
      if (i === 0) return null;
      lo = to;
      continue;
    }
    first = res.t[0];
    if (!res.more) return first;
    hi = first;
  }
  return first;
}

/** When the last bar before `time` was complete; null when nothing lies before. */
export async function stepBefore(fetch: FetchBars, symbol: string, tf: string, session: Session | undefined, time: number): Promise<number | null> {
  const q = new BarQueue(fetch, symbol, tf, session, () => time);
  await q.start(time);
  return q.bars.map((_, i) => q.end(i)).filter((t) => t < time).at(-1) ?? null;
}

/** One bar made of smaller ones. */
export function joinBars(time: number, parts: readonly Bar[]): Bar | null {
  if (parts.length === 0) return null;
  const out: Bar = { ...parts[0], time };
  for (const b of parts.slice(1)) {
    out.high = Math.max(out.high, b.high);
    out.low = Math.min(out.low, b.low);
    out.close = b.close;
    out.volume += b.volume;
  }
  return out;
}

/** The future of one chart: its own bars, and smaller ones that show how they came about. */
export class ReplayFeed {
  readonly own: BarQueue;
  readonly fine: BarQueue | null;
  private ready: Promise<void> | null = null;
  /** The last bar that was given out is not complete */
  open: number | undefined;

  constructor(
    fetch: FetchBars,
    readonly symbol: string,
    readonly tf: string,
    readonly session: Session | undefined,
    readonly grain: string,
    private readonly now: () => number,
    readonly adj?: Adj,
  ) {
    this.own = new BarQueue(fetch, symbol, tf, session, now);
    this.fine = intervalSeconds(grain) < intervalSeconds(tf) ? new BarQueue(fetch, symbol, grain, session, now) : null;
  }

  prepare(time: number): Promise<void> {
    this.ready ??= (async () => {
      await this.own.start(time);
      // Without small bars the replay goes on with whole ones.
      await this.fine?.start(time, this.own.opened(time)).catch(() => void (this.fine && (this.fine.done = true)));
    })().catch((err: unknown) => {
      this.ready = null;
      throw err;
    });
    return this.ready;
  }

  async ensure(time: number): Promise<void> {
    await this.prepare(time);
    await Promise.all([this.own.ensure(time), this.fine?.ensure(time, this.own.opened(time)).catch(() => undefined)]);
  }

  async reach(time: number): Promise<void> {
    await Promise.all([this.own.reach(time), this.fine?.reach(time).catch(() => undefined)]);
  }

  /** The day of the last step up to `time`; null when it was shorter than a day, undefined when none is known. */
  lastDay(time: number): number | null | undefined {
    const [a, b] = [this.own.lastAt(time), this.fine?.lastAt(time)];
    const fine = b !== undefined && (!a || b.time >= a.time);
    const bar = fine ? b : a;
    return bar && (isIntraday(fine ? this.grain : this.tf) ? null : bar.time);
  }

  /**
   * The time of the next step after `time`: when the next small bar is complete, or the next
   * bar of the chart where there are no small ones (`coarse`). null at the end.
   */
  nextTime(time: number): { time: number; coarse: boolean } | null {
    const { own, fine } = this;
    let i = own.next(time);
    if (!fine) return i < 0 ? null : { time: own.end(i), coarse: false };
    const k = fine.next(time);
    // Bars without small ones on the way to the next small one are steps of their own.
    for (; i >= 0 && i < own.bars.length && own.end(i) <= this.now(); i++) {
      if (k >= 0 && own.end(i) > fine.bars[k].time) break;
      if (this.inside(i) === 0) return { time: own.end(i), coarse: true };
    }
    return k < 0 ? null : { time: fine.end(k), coarse: false };
  }

  /** How many small bars there are of bar i. */
  private inside(i: number): number {
    const bars = this.fine?.bars ?? [];
    return countUntil(bars, this.own.end(i) - 1) - countUntil(bars, this.own.bars[i].time - 1);
  }

  /** Bars from `since` on (that of the last bar there is) as they stand at `time`. */
  until(time: number, since: number): Bar[] {
    const { own } = this;
    const out: Bar[] = [];
    this.open = undefined;
    for (let i = countUntil(own.bars, since - 1); i < own.bars.length && own.bars[i].time < time; i++) {
      const b = own.bars[i];
      if (own.end(i) <= time) out.push(b);
      else {
        const part = this.partial(b, time);
        if (part) {
          out.push(part);
          this.open = b.time;
        }
      }
    }
    return out;
  }

  private partial(b: Bar, time: number): Bar | null {
    const { fine } = this;
    if (!fine) return null;
    const from = countUntil(fine.bars, b.time - 1);
    let to = countUntil(fine.bars, time - 1);
    while (to > from && fine.end(to - 1) > time) to--;
    return joinBars(b.time, fine.bars.slice(from, to));
  }

  /** The smallest bars there are in (from, to], for the orders of a replay account. */
  steps(from: number, to: number): { size: number; bars: Bar[] } {
    for (const q of [this.fine, this.own]) {
      if (!q) continue;
      const bars = q.bars.filter((b, i) => b.time < to && q.end(i) > from && q.end(i) <= to);
      if (bars.length > 0 || q === this.own) return { size: intervalSeconds(q.tf), bars };
    }
    return { size: intervalSeconds(this.tf), bars: [] };
  }
}

/** Intervals a chart of `tf` can be built up from. The smallest are a minute, or a second under it, and a day for weeks and months. */
export function grainsOf(tf: string): string[] {
  const size = intervalSeconds(tf);
  const list = tf.endsWith('s') ? ['1s', '5s', '10s', '15s', '30s'] : isIntraday(tf) || tf.endsWith('D') ? ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1D'] : ['1D', '1W'];
  return list.filter((g) => {
    const s = intervalSeconds(g);
    return s < size && (size % s === 0 || tf.endsWith('M'));
  });
}

/** The longest step at which charts of all these intervals go on together: a longer bar waits for the shorter ones. */
export function commonGrain(tfs: readonly string[]): string {
  const fits = (g: string): boolean => tfs.every((tf) => tf === g || grainsOf(tf).includes(g));
  const long = (a: string, b: string): number => intervalSeconds(b) - intervalSeconds(a);
  const all = [...new Set([...tfs, ...tfs.flatMap(grainsOf)])].sort(long);
  return all.find(fits) ?? [...tfs].sort(long).at(-1) ?? '';
}
