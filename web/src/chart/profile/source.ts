import { intervalSeconds } from '../../core/time';
import { getBars, isAbort } from '../../net/api';
import type { BarsQuery } from '../../net/api';
import type { Adj, BarsResponse, Session } from '../../net/types';
import type { ChartController } from '../controller';
import { countUntil } from '../data';
import { bought } from '../loader';
import type { ProfileBar } from './engine';

export type FetchBars = (symbol: string, tf: string, q: BarsQuery) => Promise<BarsResponse>;

/** From fine to coarse; seconds exist for few markets and only for hours back. */
const SIZES: readonly string[] = ['1m', '5m', '15m', '30m', '1h', '4h', '1D'];
/** Bars per request, at most what the server gives in one answer */
const CHUNK = 7200;
/** A profile is made of this many bars at most; more are neither faster to load nor visibly better. */
export const MOST_BARS = 6000;
const RETRY = 15_000;
/** The chunk with the newest bars is asked for again after this time, if live prices came in. */
const REFRESH = 60_000;
const KEPT_CHUNKS = 120;

interface Chunk {
  bars: ProfileBar[];
  /** When it was asked for */
  at: number;
  /** The newest bar is in it: it goes out of date */
  tail: boolean;
  loading: boolean;
  failed: boolean;
}

/** Share of all hours in which a market trades, to guess how many bars a time span has. */
export function density(kind: string | undefined, session: Session | undefined): number {
  if (kind === 'crypto') return 1;
  if (kind === 'fx' || kind === 'future') return 0.7;
  return session === 'eth' ? 0.48 : 0.2;
}

/** The finest interval that covers a span with at most `most` bars. */
export function finestInterval(seconds: number, share: number, most = MOST_BARS, sizes: readonly string[] = SIZES): string {
  return sizes.find((tf) => (seconds / intervalSeconds(tf)) * (tf === '1D' ? 0.7 : share) <= most) ?? sizes[sizes.length - 1];
}

/**
 * Fine bars that go on where coarser ones end. A source keeps its fine bars for so many days, so they
 * begin anywhere in a coarse one: what that one holds already is not counted twice.
 */
const after = (end: number, fine: ProfileBar[]): ProfileBar[] => (fine[0].time >= end ? fine : fine.slice(countUntil(fine, end - 1)));

/** Which bars of a symbol and interval */
type Hours = { session?: Session; adj?: Adj };
const seriesKey = (symbol: string, tf: string, h: Hours): string => `${symbol}|${h.session ?? ''}|${h.adj ?? ''}|${tf}`;

/** Bars by symbol, session and interval, in pieces of fixed length, shared by all charts. */
export class ChunkCache {
  private chunks = new Map<string, Chunk>();
  /** Times before which the source has nothing of an interval */
  private floors = new Map<string, number>();
  private waiting = new Map<string, Set<() => void>>();

  constructor(private readonly fetch: FetchBars = getBars) {}

  floor(series: string): number {
    return this.floors.get(series) ?? 0;
  }

  /** What is there of a chunk now; asks for it when it is missing or out of date. */
  chunk(symbol: string, tf: string, hours: Hours, n: number, stale: number, done: () => void): Chunk {
    const series = seriesKey(symbol, tf, hours);
    const key = `${series}|${n}`;
    let c = this.chunks.get(key);
    const now = Date.now();
    const wanted = !c || (c.failed && now - c.at > RETRY) || (c.tail && !c.loading && stale > c.at && now - c.at > REFRESH);
    if (c) {
      // Least recently used first.
      this.chunks.delete(key);
      this.chunks.set(key, c);
    }
    if (c?.loading || wanted) {
      const set = this.waiting.get(key) ?? new Set();
      set.add(done);
      this.waiting.set(key, set);
    }
    if (!wanted) return c as Chunk;
    c = { bars: c?.bars ?? [], at: now, tail: c?.tail ?? false, loading: true, failed: false };
    this.chunks.set(key, c);
    for (const old of this.chunks.keys()) {
      if (this.chunks.size <= KEPT_CHUNKS) break;
      if (!this.chunks.get(old)?.loading) this.chunks.delete(old);
    }
    void this.load(c, key, series, symbol, tf, hours, n);
    return c;
  }

  private async load(c: Chunk, key: string, series: string, symbol: string, tf: string, hours: Hours, n: number): Promise<void> {
    const span = CHUNK * intervalSeconds(tf);
    const from = n * span;
    const to = from + span - 1;
    try {
      const r = await this.fetch(symbol, tf, { from: Math.max(1, from), to, limit: 20_000, ...hours });
      c.bars = r.t.map((time, i) => ({ time, open: r.o[i], high: r.h[i], low: r.l[i], close: r.c[i], volume: r.v?.[i] ?? 0, ...bought(r.b?.[i]) }));
      c.tail = !r.newer;
      const first = r.t[0];
      // Sources keep fine bars for a limited time only.
      if (first === undefined) this.raise(series, to + 1);
      else if (first > from && !r.more) this.raise(series, first);
    } catch (err) {
      c.failed = !isAbort(err);
    } finally {
      c.loading = false;
      const set = this.waiting.get(key);
      this.waiting.delete(key);
      set?.forEach((f) => f());
    }
  }

  private raise(series: string, time: number): void {
    this.floors.set(series, Math.max(this.floor(series), time));
  }
}

export const chunkCache = new ChunkCache();

export interface SourceResult {
  bars: ProfileBar[];
  /** Interval of the finest part */
  tf: string;
  /** Better bars are on their way */
  loading: boolean;
}

/**
 * Bars for profiles of one chart: the finest interval that covers the range with a bounded
 * number of bars, the chart's own bars until those have come, and live volume on top.
 */
export class BarSource {
  /** Volume that came in live, as small bars, with the moment it was seen */
  private live: Array<ProfileBar & { seen: number }> = [];
  private last: { time: number; close: number; volume: number; buy?: number } | null = null;
  private lastSeen = 0;
  private readonly listeners = new Set<() => void>();
  private readonly off: Array<() => void>;
  private readonly arrived = (): void => this.listeners.forEach((f) => f());

  constructor(
    private readonly c: ChartController,
    private readonly cache: ChunkCache = chunkCache,
  ) {
    this.off = [
      c.events.on('bars', ({ reason }) => {
        if (reason === 'live') this.onLive();
        else this.remember();
      }),
      c.events.on('status', (s) => {
        if (s.state === 'loading') this.live = [];
      }),
    ];
    this.remember();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  destroy(): void {
    this.off.forEach((f) => f());
    this.listeners.clear();
  }

  private remember(): void {
    const b = this.c.data.allSourceBars().at(-1);
    this.last = b ? { time: b.time, close: b.close, volume: b.volume, buy: b.buy } : null;
  }

  private onLive(): void {
    const b = this.c.data.allSourceBars().at(-1);
    if (!b) return;
    const was = this.last;
    const same = was?.time === b.time;
    const volume = b.volume - (same ? was.volume : 0);
    const buy = b.buy === undefined ? undefined : same ? (was.buy === undefined ? undefined : b.buy - was.buy) : b.buy;
    const open = was?.close ?? b.open;
    this.remember();
    if (volume <= 0) return;
    this.lastSeen = Date.now();
    this.live.push({ time: b.time, open, close: b.close, high: Math.max(open, b.close), low: Math.min(open, b.close), volume, ...bought(buy), seen: this.lastSeen });
    if (this.live.length > 5000) this.live.splice(0, 1000);
  }

  /** Why there can be no profile, as an i18n key; '' when there can be. */
  problem(): string {
    if (this.c.info?.hasVolume === false) return 'profile.noVolume';
    const src = this.c.data.allSourceBars();
    // A few bars without volume are normal; none at all with any means the source has none.
    return src.length > 0 && !src.some((b) => b.volume > 0) ? 'profile.noVolume' : '';
  }

  /**
   * Bars that open in [from, to). `tf` asks for one interval (time blocks need no finer one);
   * `session` for other hours than the chart shows; `sizes` are the intervals to choose from.
   */
  get(from: number, to: number, o: { tf?: string; session?: Session; most?: number; sizes?: readonly string[] } = {}): SourceResult {
    const { c } = this;
    const sizes = o.sizes ?? SIZES;
    const src = c.data.allSourceBars();
    const own = c.tf;
    const session = o.session ?? c.session;
    const cut = c.data.cutoffTime;
    const end = cut === null ? to : Math.min(to, cut);
    const inRange = <T extends { time: number }>(l: readonly T[]): T[] => l.slice(countUntil(l, from - 1), countUntil(l, end - 1));
    const step = intervalSeconds(own);
    const now = src.at(-1)?.time ?? from;
    const until = Math.min(end, now + step);
    const want = o.tf ?? finestInterval(Math.max(0, until - from), density(c.info?.kind, session), o.most, sizes);
    const sameHours = !o.session || o.session === c.session;
    if (intervalSeconds(want) >= step && sameHours) return { bars: inRange(src), tf: own, loading: false };

    const parts: ProfileBar[][] = [];
    let loading = false;
    let stop = until;
    let finest = own;
    // What the finest interval does not reach back to comes from the next coarser ones.
    for (const tf of sizes.slice(Math.max(0, sizes.indexOf(want)))) {
      const size = intervalSeconds(tf);
      if (size >= step && sameHours) break;
      const start = Math.max(from, this.cache.floor(seriesKey(c.symbol, tf, { session, adj: c.adj })));
      if (start >= stop) continue;
      const span = CHUNK * size;
      const got: ProfileBar[] = [];
      let wait = false;
      let broken = false;
      let asked = Infinity;
      for (let n = Math.floor(start / span); n * span < stop; n++) {
        const k = this.cache.chunk(c.symbol, tf, { session, adj: c.adj }, n, this.lastSeen, this.arrived);
        wait ||= k.loading && k.bars.length === 0;
        broken ||= k.failed && k.bars.length === 0;
        if (k.tail) asked = k.at;
        for (const b of k.bars) if (b.time >= start && b.time < stop) got.push(b);
      }
      if (wait) {
        loading = true;
        break;
      }
      if (broken) break;
      if (got.length > 0) {
        if (parts.length > 0) parts[0] = after(got[got.length - 1].time + size, parts[0]);
        if (finest === own) finest = tf;
        // Live volume the last answer did not have yet
        if (stop === until && asked < Infinity) for (const b of this.live) if (b.seen > asked && b.time >= start && b.time < stop) got.push(b);
        parts.unshift(got);
        stop = got[0].time;
      }
      if (start <= from) {
        stop = from;
        break;
      }
    }
    if (stop > from) {
      const rest = src.slice(countUntil(src, from - 1), countUntil(src, stop - 1));
      if (rest.length > 0) {
        if (parts.length > 0) parts[0] = after(rest[rest.length - 1].time + step, parts[0]);
        parts.unshift(rest);
      }
    }
    return { bars: parts.flat(), tf: finest, loading };
  }
}

const sources = new WeakMap<ChartController, { source: BarSource; users: number }>();

/** One source per chart, for as long as someone uses it. */
export function useBarSource(c: ChartController): { source: BarSource; release(): void } {
  const entry = sources.get(c) ?? { source: new BarSource(c), users: 0 };
  sources.set(c, entry);
  entry.users++;
  return {
    source: entry.source,
    release: () => {
      if (--entry.users > 0) return;
      entry.source.destroy();
      sources.delete(c);
    },
  };
}
