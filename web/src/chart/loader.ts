import type { BarsQuery } from '../net/api-first';
import { ApiError, isAbort, wasEarly } from '../net/api-first';
import type { Bar, BarsResponse, Adj, Session, SymbolInfo, WSBarMsg } from '../net/types';
import { intervalSeconds } from '../core/time';
import { Disposer, type Unsub } from '../core/events';
import type { ChartController } from './controller';
import type { Mender } from './mend';

/** What a chart needs from the outside world. */
export interface MarketApi {
  bars(symbol: string, tf: string, q: BarsQuery): Promise<BarsResponse>;
  info(symbol: string): Promise<SymbolInfo>;
  subscribe(chart: string, symbol: string, tf: string, session?: Session, adj?: Adj): void;
  unsubscribe(chart: string): void;
  onBar(fn: (m: WSBarMsg) => void): Unsub;
  /** The connection is back after a break */
  onResumed(fn: () => void): Unsub;
}

/** What a replay tells a chart: until when it may see bars. */
export interface ReplayGate {
  /** The present, in seconds; what opens then or later is not to be seen */
  readonly time: number;
  /** Time of a last bar that is not complete */
  readonly open?: number;
  /** Bars that opened before `time`, the last one as it stood then; it is left out when nobody knows how it stood. */
  seal(bars: Bar[]): Promise<Bar[]>;
}

export const FIRST = 500;
export const PAGE = 1000;
export const MOST = 5000;
/** Pages of the history that "to the first bar" fetches at most */
const DEEPEST = 20;
/** Loads more when fewer bars than this are left beyond the edge of the screen. */
const EDGE = 60;
export const RETRY_MS = 5000;
/** An answer that comes sooner changes the chart in one go; after this the old bars no longer stand there as if they were meant. */
export const LATE_MS = 200;

/** Kept only where it is known: a bar without it is one of which nobody can say. */
export const bought = (b: number | null | undefined): { buy?: number } => (typeof b === 'number' ? { buy: b } : {});

export const toBars = (r: BarsResponse): Bar[] =>
  r.t.map((time, i) => ({
    time,
    open: r.o[i],
    high: r.h[i],
    low: r.l[i],
    close: r.c[i],
    volume: r.v?.[i] ?? 0,
    ...bought(r.b?.[i]),
  }));

/**
 * First logical index of a view from `a` to `b`. Of what lies before the history a few bars stay,
 * or, with `gap`, as much as there is history in the view.
 */
export const viewStart = (a: number, b: number, gap: boolean): number => Math.max(a, gap ? Math.min(-5, -b) : -5);

export interface LoadOptions {
  range?: { from: number; to: number };
  /** Time to have in the middle */
  at?: number;
  /** Keep the bar width that is set instead of the default view */
  keepSpacing?: boolean;
}

/** Fetches bars for one chart: first page, older and newer pages, jumps, live bars. */
export class BarLoader {
  private abort = new AbortController();
  paging = false;
  private failedAt = 0;
  /** Session of the bars when the chart asks for the symbol's own */
  private served: Session | undefined;
  private adj: Adj | undefined;
  private readonly off = new Disposer();

  constructor(
    private readonly c: ChartController,
    private readonly api: MarketApi,
  ) {
    this.off.add(
      api.onBar((m) => this.onBar(m)),
      api.onResumed(() => this.resumed()),
      c.events.on('range', (r) => void this.onRange(r)),
    );
  }

  destroy(): void {
    this.abort.abort();
    clearTimeout(this.timer);
    this.mender?.forget();
    this.off.dispose();
    this.api.unsubscribe(this.c.id);
  }

  private asked: LoadOptions = {};
  /** What came live since the newest bars were asked for, the last of each: the answer may have been written before. */
  heard: Map<string, WSBarMsg> | null = null;

  /** Fills gaps and lets old bars go; it comes after the first picture. */
  mender: Mender | null = null;
  /** Time of the newest bar at a break before it came */
  broke: number | null = null;

  private resumed(): void {
    // What is still on its way may be so for ever, and those on the chart may be of another interval.
    if (this.c.data.length === 0 || this.busy) return void this.load(this.asked);
    this.broke ??= this.c.data.allSourceBars().at(-1)?.time ?? null;
    void this.mender?.fill();
  }

  /** The symbol whose bars are on the chart: another than was asked for until its own are there */
  private of = '';
  /** Others were asked for and are not there yet */
  busy = false;
  /** They are there, the time that was asked for is not in sight yet */
  moving = false;
  get stale(): boolean {
    return this.of !== this.c.symbol;
  }

  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The bars that were asked for take a while */
  late = false;

  /** Bars, axis and last price of another symbol would be read as those of the new one: they go. Those of another interval only stand back. */
  private readonly wait = (): void => {
    const { c } = this;
    this.timer = undefined;
    this.late = true;
    if (this.stale && c.data.length > 0) c.blank();
    c.events.emit('late', true);
  };

  private settle(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.late) return;
    this.late = false;
    this.c.events.emit('late', false);
  }

  get signal(): AbortSignal {
    return this.abort.signal;
  }

  query(q: BarsQuery): Promise<BarsResponse> {
    const { symbol, tf, session, adj, replay } = this.c;
    // A replay does not even ask for what it must not see.
    const cut = replay && !q.before ? { to: Math.min(q.to ?? Infinity, replay.time - 1) } : {};
    return this.api.bars(symbol, tf, { ...q, ...cut, session, adj, signal: this.abort.signal });
  }

  private async bars(res: BarsResponse): Promise<Bar[]> {
    const bars = toBars(res);
    return this.c.replay ? this.c.replay.seal(bars) : bars;
  }

  async load(o: LoadOptions): Promise<void> {
    const { c } = this;
    this.abort.abort();
    const abort = (this.abort = new AbortController());
    this.mender?.forget();
    this.broke = null;
    this.paging = false;
    this.failedAt = 0;
    this.busy = true;
    this.moving = Boolean(o.at || o.range);
    this.asked = o;
    this.heard = new Map();
    const { symbol, tf, session, adj } = c;
    c.events.emit('status', { state: 'loading' });
    // Somebody who goes on to the next symbol before the answer does not begin the wait anew.
    if (this.late) this.wait();
    else this.timer ??= setTimeout(this.wait, LATE_MS);
    if (c.replay) this.api.unsubscribe(c.id);
    else this.api.subscribe(c.id, symbol, tf, session, adj);
    this.loadInfo(symbol, abort);
    try {
      const res = await this.query({ limit: FIRST });
      const bars = await this.bars(res);
      if (abort.signal.aborted) return;
      this.served = res.session;
      this.adj = res.adj;
      c.adopt(res.symbol, res.tf);
      this.of = c.symbol;
      this.busy = false;
      c.quietly(() => {
        c.data.setCutoff(c.replay?.time ?? null);
        c.data.setAll(bars, { more: res.more });
        if (!o.keepSpacing) c.showLatest();
        else c.lwc.timeScale().scrollToRealTime();
      });
      this.hearAgain();
      this.settle();
      c.events.emit('status', { state: 'ready' });
      if (o.at) await this.goTo(o.at);
      if (o.range) await this.showRange(o.range.from, o.range.to);
      if (abort.signal.aborted) return;
      if (wasEarly(res)) this.resumed();
      if (!this.moving) return;
      this.moving = false;
      c.scales.fit();
    } catch (error) {
      if (abort.signal.aborted || isAbort(error)) return;
      const finest = error instanceof ApiError && (error.body as { finest?: string } | undefined)?.finest;
      if (finest && c.settleFor(finest)) return this.load(o);
      // Old bars of another symbol under a new title would mislead.
      this.of = c.symbol;
      this.busy = this.moving = false;
      this.heard = null;
      c.data.setAll([], { more: false });
      this.settle();
      c.events.emit('status', { state: 'error', error });
    }
  }

  private loadInfo(symbol: string, abort: AbortController): void {
    if (this.c.info?.symbol === symbol) return;
    this.api.info(symbol).then(
      (info) => {
        if (!abort.signal.aborted) this.c.setInfo(info);
      },
      () => undefined, // Prices are then formatted by their size.
    );
  }

  hearAgain(): void {
    const { heard } = this;
    this.heard = null;
    heard?.forEach((m) => this.onBar(m, true));
  }

  /** `again`: the bars on the chart may be newer. */
  private onBar(m: WSBarMsg, again = false): void {
    const { c } = this;
    this.heard?.set([m.symbol, m.tf, m.session, m.adj, m.t].join(), m);
    // While others are on their way the bars on the chart may be those of another symbol: its price would jump.
    if (this.busy || c.replay || m.symbol !== c.symbol || m.tf !== c.tf || m.adj !== this.adj) return;
    const session = c.session ?? this.served;
    if (m.session && session && m.session !== session) return;
    const last = again && c.data.allSourceBars().at(-1);
    // While a bar is not over it only grows.
    if (last && last.time === m.t && (m.v < last.volume || m.h < last.high || m.l > last.low)) return;
    const before = c.data.allSourceBars().at(-1)?.time ?? 0;
    const there = c.data.applyLive({ time: m.t, open: m.o, high: m.h, low: m.l, close: m.c, volume: m.v, ...bought(m.b) });
    if (there && m.t > before) this.mender?.came(m, before);
  }

  private async onRange(r: { from: number; to: number }): Promise<void> {
    const { data } = this.c;
    if (this.paging || data.length === 0 || Date.now() - this.failedAt < RETRY_MS) return;
    if (r.from < EDGE && data.more) await this.page('older');
    else if (r.to > data.length - EDGE && data.hasNewer) await this.page('newer');
  }

  private async page(dir: 'older' | 'newer', limit = PAGE): Promise<void> {
    const { data } = this.c;
    const src = data.allSourceBars();
    if (src.length === 0) return;
    this.paging = true;
    const { signal } = this.abort;
    try {
      if (dir === 'older') {
        const res = await this.query({ before: src[0].time, limit });
        // An empty page although more was promised: do not ask for ever.
        if (!signal.aborted) data.prepend(toBars(res), res.more && res.t.length > 0);
      } else {
        const from = src[src.length - 1].time;
        await this.window(from, from + this.span(PAGE), (bars, hasNewer) => data.append(bars, hasNewer));
      }
    } catch (err) {
      if (!isAbort(err)) this.failedAt = Date.now();
    } finally {
      if (!signal.aborted) this.paging = false;
    }
  }

  /** Seconds that surely hold n bars, with nights and weekends. */
  private span(n: number): number {
    return n * intervalSeconds(this.c.tf) * (intervalSeconds(this.c.tf) < 86_400 ? 5 : 1.6);
  }

  private async window(
    from: number,
    to: number,
    apply: (bars: Bar[], hasNewer: boolean, more: boolean) => void,
  ): Promise<void> {
    const { signal } = this.abort;
    const { replay } = this.c;
    const present = replay?.time ?? Infinity;
    if (from >= present) return apply([], false, true);
    const res = await this.query({ from, to, limit: MOST });
    const bars = await this.bars(res);
    const newer = replay ? to < replay.time - 1 || res.t.length >= MOST : (res.newer ?? to < Date.now() / 1000);
    // Not what a replay that began meanwhile, or went back, must not see.
    if (!signal.aborted && (this.c.replay?.time ?? Infinity) >= present) apply(bars, newer, res.more);
  }

  /** Makes sure the bars around these times are loaded, in one piece. */
  private async cover(from: number, to: number): Promise<void> {
    const { data } = this.c;
    const src = data.allSourceBars();
    if (src.length === 0) return;
    const first = src[0].time;
    const last = src[src.length - 1].time;
    if (from >= first || !data.more) {
      if (to <= last || !data.hasNewer) return;
    }
    const step = intervalSeconds(this.c.tf);
    const pad = Math.min(this.span(200), from - 1);
    this.paging = true;
    try {
      if (from < first && (first - from) / step < MOST * 1.5 && to >= first - pad) {
        await this.window(from - pad, first - 1, (bars, _n, more) => data.prepend(bars, more));
        // Everything asked for may not have fitted; go on in pages.
        for (let i = 0; i < 3; i++) {
          const at = data.allSourceBars()[0].time;
          if (at <= from || !data.more) break;
          const res = await this.query({ before: at, limit: MOST });
          data.prepend(toBars(res), res.more && res.t.length > 0);
        }
        return;
      }
      await this.window(from - pad, Math.max(to, from) + pad, (bars, hasNewer, more) => {
        if (bars.length > 0) this.c.quietly(() => data.setAll(bars, { more, hasNewer }));
      });
    } finally {
      this.paging = false;
    }
  }

  /** Scrolls so that the bar at `sec` is in the middle, loading what is needed. */
  async goTo(sec: number): Promise<void> {
    const { c } = this;
    await this.cover(sec, sec);
    // No bars around that date: it lies before the history, which may begin long before what is loaded.
    await this.reach(sec, MOST);
    const at = c.time.timeToLogical(Math.max(sec, c.data.bars[0]?.time ?? sec));
    const r = c.lwc.timeScale().getVisibleLogicalRange();
    if (at === null || !r) return;
    const half = (r.to - r.from) / 2;
    c.lwc.timeScale().setVisibleLogicalRange({ from: at - half, to: at + half });
  }

  /** Loads back to a time, or all there is before it, and leaves the view where it is. False when the bars did not come. */
  async reach(sec: number, limit = Math.max(PAGE, Math.min(MOST, 50 - Math.floor(this.c.time.timeToLogical(sec) ?? -MOST)))): Promise<boolean> {
    const { data } = this.c;
    const { signal } = this.abort;
    for (let i = 0; i < DEEPEST; i++) {
      while (this.paging && !signal.aborted) await new Promise((r) => setTimeout(r, 50));
      const first = data.allSourceBars()[0]?.time;
      if (signal.aborted || first === undefined) return false;
      if (first <= sec || !data.more) return true;
      const failed = this.failedAt;
      await this.page('older', limit);
      if (this.failedAt !== failed) return false;
    }
    return false;
  }

  /** Loads what is left of the history and shows where it begins. */
  async goToFirst(): Promise<void> {
    const { c } = this;
    const { signal } = this.abort;
    await this.reach(-Infinity, MOST);
    const r = c.lwc.timeScale().getVisibleLogicalRange();
    if (signal.aborted || !r) return;
    const gap = (r.to - r.from) * 0.05;
    c.lwc.timeScale().setVisibleLogicalRange({ from: -gap, to: r.to - r.from - gap });
  }

  async showRange(from: number, to: number, gap = false): Promise<void> {
    const { c } = this;
    await this.cover(from, to);
    const a = c.time.timeToLogical(from);
    const b = c.time.timeToLogical(to);
    if (a === null || b === null || b <= a) return;
    const start = viewStart(a, b, gap);
    const r = c.lwc.timeScale().getVisibleLogicalRange();
    // All of it lies before the history: then this shows where that begins.
    c.lwc.timeScale().setVisibleLogicalRange({ from: start, to: b > start + 1 || !r ? Math.max(b, start + 1) : start + r.to - r.from });
  }
}
