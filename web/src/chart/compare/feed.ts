import { isAbort } from '../../net/api';
import type { Adj, Bar, Session, SymbolInfo, WSBarMsg } from '../../net/types';
import { intervalSeconds } from '../../core/time';
import { toBars, type MarketApi } from '../loader';
import { AlignedBars } from './align';

const PAGE = 5000;
/** A coin has five times the minutes of a stock, so one span of the chart may take several pages. */
const MOST_PAGES = 8;

export interface FeedOwner {
  tf(): string;
  session(): Session | undefined;
  adj(): Adj | undefined;
  zone(): string;
  /** `live`: at most the last two bars differ */
  changed(what: 'bars' | 'live' | 'status'): void;
}

/** Bars of one compared symbol, over the same span of time as the chart's, and live. */
export class CompareFeed {
  readonly bars = new AlignedBars();
  info: SymbolInfo | null = null;
  loading = true;
  error = '';
  private abort = new AbortController();
  private served: Session | undefined;
  private live = false;

  constructor(
    private readonly api: MarketApi,
    /** Id of its subscription */
    private readonly id: string,
    readonly symbol: string,
    private readonly owner: FeedOwner,
  ) {}

  private asked = '';
  private from = Infinity;

  /** Has the bars that go with this span of the chart; without `to` up to now, and live. */
  cover(from: number, to?: number): void {
    const { owner } = this;
    const asked = `${owner.tf()}|${owner.session() ?? ''}|${owner.adj() ?? ''}`;
    const live = to === undefined;
    if (asked !== this.asked || this.error || (live && !this.live) || from > (this.bars.last?.time ?? Infinity)) {
      this.asked = asked;
      void this.load(from, to);
    } else if (from < this.from) {
      const until = this.from;
      this.from = from;
      void this.extend(from, until);
    } else if (!live) {
      this.live = false;
      void this.extend(this.bars.last?.time ?? from, to);
    }
  }

  /** Starts over for one span. */
  private async load(from: number, to?: number): Promise<void> {
    this.abort.abort();
    const { signal } = (this.abort = new AbortController());
    const { owner } = this;
    this.bars.clear();
    this.loading = true;
    this.error = '';
    this.from = from;
    this.live = to === undefined;
    owner.changed('bars');
    this.api.subscribe(this.id, this.symbol, owner.tf(), owner.session(), owner.adj());
    try {
      const info = this.info ?? (await this.api.info(this.symbol).catch(() => null));
      if (signal.aborted) return;
      this.info = info;
      this.setZones();
      await this.fetch(from, to, signal);
      if (signal.aborted) return;
    } catch (err) {
      if (signal.aborted || isAbort(err)) return;
      this.error = (err as Error).message;
    }
    this.loading = false;
    owner.changed('bars');
    // The chart may have got older bars meanwhile.
    if (this.from < from && !this.error) void this.extend(this.from, from);
  }

  /** The chart's own zone may be known later than the bars. */
  setZones(): void {
    this.bars.setZones(this.owner.tf(), this.owner.zone(), this.info?.timezone ?? this.owner.zone());
  }

  /** Another page: older bars, or those a lost connection missed. */
  async extend(from: number, to?: number): Promise<void> {
    if (this.loading || this.error) return;
    const { signal } = this.abort;
    try {
      await this.fetch(from, to, signal);
      if (!signal.aborted) this.owner.changed('bars');
    } catch {
      // What is there stays; the next page or reconnect asks again.
    }
  }

  private async fetch(from: number, to: number | undefined, signal: AbortSignal): Promise<void> {
    // The bar that goes with the chart's first one may have opened before it.
    let at = from - intervalSeconds(this.owner.tf()) * 2;
    for (let i = 0; i < MOST_PAGES; i++) {
      const res = await this.api.bars(this.symbol, this.owner.tf(), { from: Math.max(at, 0), to, limit: PAGE, session: this.owner.session(), adj: this.owner.adj(), signal });
      if (signal.aborted) return;
      this.served = res.session;
      this.bars.merge(toBars(res));
      const last = res.t.at(-1);
      if (!res.newer || last === undefined || res.t.length < PAGE || (to !== undefined && last >= to)) return;
      at = last + 1;
    }
  }

  onBar(m: WSBarMsg): void {
    if (!this.live || this.loading || m.symbol !== this.symbol || m.tf !== this.owner.tf()) return;
    if (m.session && this.served && m.session !== this.served) return;
    const bar: Bar = { time: m.t, open: m.o, high: m.h, low: m.l, close: m.c, volume: m.v };
    if (this.bars.push(bar)) this.owner.changed('live');
  }

  destroy(): void {
    this.abort.abort();
    this.api.unsubscribe(this.id);
  }
}
