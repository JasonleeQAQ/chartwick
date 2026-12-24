import type { BarsQuery } from '../net/api-first';
import { isAbort } from '../net/api-first';
import type { Bar, BarsResponse, Adj, Session, SymbolInfo, WSBarMsg } from '../net/types';
import { intervalSeconds } from '../core/time';
import { Disposer, type Unsub } from '../core/events';
import type { ChartController } from './controller';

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

const FIRST = 500;
const PAGE = 1000;
const MOST = 5000;
/** Pages of the history that "to the first bar" fetches at most */
const DEEPEST = 20;
/** Loads more when fewer bars than this are left beyond the edge of the screen. */
const EDGE = 60;
const RETRY_MS = 5000;
/** An answer that comes sooner changes the chart in one go; after this the old bars no longer stand there as if they were meant. */
export const LATE_MS = 200;

export const toBars = (r: BarsResponse): Bar[] =>
  r.t.map((time, i) => ({
    time,
    open: r.o[i],
    high: r.h[i],
    low: r.l[i],
    close: r.c[i],
    volume: r.v?.[i] ?? 0,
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
  private paging = false;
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
      api.onResumed(() => void this.refreshTail()),
      c.events.on('range', (r) => void this.onRange(r)),
    );
  }

  destroy(): void {
    this.abort.abort();
    clearTimeout(this.timer);
    this.off.dispose();
    this.api.unsubscribe(this.c.id);
  }

  /** The symbol whose bars are on the chart: another than was asked for until its own are there */
  private of = '';
  /** Others were asked for and are not there yet */
  busy = false;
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

  private query(q: BarsQuery): Promise<BarsResponse> {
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
    this.paging = false;
    this.failedAt = 0;
    this.busy = true;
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
      const other = this.stale;
      c.adopt(res.symbol, res.tf);
      this.of = c.symbol;
      this.busy = false;
      c.quietly(() => {
        c.data.setCutoff(c.replay?.time ?? null);
        c.data.setAll(bars, { more: res.more });
        if (!o.keepSpacing) c.showLatest();
        else c.lwc.timeScale().scrollToRealTime();
      });
      if (other) c.scales.fitOnce();
      this.settle();
      c.events.emit('status', { state: 'ready' });
      if (o.at) await this.goTo(o.at);
      if (o.range) await this.showRange(o.range.from, o.range.to);
    } catch (error) {
      if (abort.signal.aborted || isAbort(error)) return;
      // Old bars of another symbol under a new title would mislead.
      this.of = c.symbol;
      this.busy = false;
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

  private onBar(m: WSBarMsg): void {
    const { c } = this;
    // While others are on their way the bars on the chart may be those of another symbol: its price would jump.
    if (this.busy || c.replay || m.symbol !== c.symbol || m.tf !== c.tf || m.adj !== this.adj) return;
    const session = c.session ?? this.served;
    if (m.session && session && m.session !== session) return;
    c.data.applyLive({ time: m.t, open: m.o, high: m.h, low: m.l, close: m.c, volume: m.v });
  }

  /** Fills the gap a lost connection left. */
  private async refreshTail(): Promise<void> {
    const { c } = this;
    if (c.data.length === 0) return this.load({});
    if (c.data.hasNewer || c.replay) return;
    const { signal } = this.abort;
    try {
      const res = await this.query({ limit: FIRST });
      if (signal.aborted) return;
      const bars = toBars(res);
      const last = c.data.allSourceBars().at(-1)?.time ?? 0;
      // More was missed than one page holds: start over rather than show a hole.
      if (bars.length > 0 && bars[0].time > last) return await this.load({});
      c.data.append(bars);
    } catch {
      // Live bars continue; the next reconnect tries again.
    }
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
    if (replay && from >= replay.time) return apply([], false, true);
    const res = await this.query({ from, to, limit: MOST });
    const bars = await this.bars(res);
    const newer = replay ? to < replay.time - 1 || res.t.length >= MOST : (res.newer ?? to < Date.now() / 1000);
    if (!signal.aborted) apply(bars, newer, res.more);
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
    const at = c.time.timeToLogical(Math.max(sec, c.data.bars[0]?.time ?? sec));
    const r = c.lwc.timeScale().getVisibleLogicalRange();
    if (at === null || !r) return;
    const half = (r.to - r.from) / 2;
    c.lwc.timeScale().setVisibleLogicalRange({ from: at - half, to: at + half });
  }

  /** Loads what is left of the history and shows where it begins. */
  async goToFirst(): Promise<void> {
    const { c } = this;
    const { signal } = this.abort;
    this.failedAt = 0;
    for (let i = 0; i < DEEPEST && c.data.more && !this.failedAt; i++) {
      while (this.paging && !signal.aborted) await new Promise((r) => setTimeout(r, 50));
      if (signal.aborted) return;
      await this.page('older', MOST);
    }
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
