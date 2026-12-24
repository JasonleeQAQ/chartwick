import type { ChartController } from '../../chart/controller';
import type { ReplayGate } from '../../chart/loader';
import { Disposer, Emitter } from '../../core/events';
import { intervalSeconds, isIntraday } from '../../core/time';
import { ApiError } from '../../net/api';
import type { Bar } from '../../net/types';
import { commonGrain, firstTime, grainsOf, ReplayFeed, stepBefore, type FetchBars } from './feed';
import type { ReplayEvents, ReplayState } from './state';

interface Seat {
  c: ChartController;
  feed: ReplayFeed;
  gate: ReplayGate;
  off: Disposer;
  /** The last interval that had bars at the time of the replay, and the step it had */
  good?: { symbol: string; tf: string; grain: string };
}

export interface ReplayDeps {
  fetch: FetchBars;
  charts(): ChartController[];
  layout(): string;
  now(): number;
}

/** The clock of a replay, and the charts that show the past as if it were now. */
export class ReplaySession {
  readonly events = new Emitter<ReplayEvents>();
  private state: ReplayState | null = null;
  private seats = new Map<string, Seat>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private rate = 1;
  private stepping: Promise<boolean> | null = null;
  /** Grows with every jump: what was under way before it is void */
  private epoch = 0;
  private toldCoarse = false;
  private moving: Promise<unknown> | null = null;
  /** Asked before the replay goes back in time or ends: orders may be in the way. */
  guard: ((to: number | null) => Promise<boolean>) | null = null;
  /** How far the orders of a stored replay are: it may have been stored before its last steps. */
  reached: ((s: ReplayState) => number) | null = null;

  constructor(private readonly deps: ReplayDeps) {}

  get on(): boolean {
    return this.state !== null;
  }
  get time(): number {
    return this.state?.time ?? 0;
  }
  get playing(): boolean {
    return this.running;
  }
  get speed(): number {
    return this.rate;
  }
  get all(): boolean {
    return this.state?.all ?? false;
  }
  get grain(): string {
    return this.state?.grain ?? '';
  }
  get account(): string | undefined {
    return this.state?.account;
  }
  /** The step as it is: the chosen one, or by itself the longest that suits all charts. */
  get auto(): string {
    const tfs = this.all ? [...this.seats.values()].map((s) => s.c.tf) : [];
    return tfs.length > 1 ? commonGrain(tfs) : (this.state?.tf ?? '');
  }
  /** What the clock shows: the time, or the day of the last bar where days are the steps. */
  get shown(): { time: number; days: boolean } {
    const day = this.lead()?.feed.lastDay(this.time);
    // Before its bars are read the length of a step has to do.
    const days = day === undefined ? !isIntraday(this.grain || this.auto) : day !== null;
    return { time: day ?? (days ? this.time - 1 : this.time), days };
  }
  snapshot = (): ReplayState | null => (this.state ? { ...this.state } : null);

  /** The chart whose bars make the steps. */
  leader(): ChartController | null {
    return this.lead()?.c ?? null;
  }

  private lead(): Seat | undefined {
    return this.seats.get(this.state?.leader ?? '') ?? this.seats.values().next().value;
  }

  has = (c: ChartController | null | undefined): boolean => Boolean(c && this.seats.get(c.id)?.c === c);
  feedOf = (c: ChartController): ReplayFeed | undefined => this.seats.get(c.id)?.feed;

  /** Starts with the bar at `at` as the last one, or moves a running replay there. */
  async start(c: ChartController, at: number, o: { all?: boolean } = {}): Promise<boolean> {
    let probe = new ReplayFeed(this.fetchOf(c), c.symbol, c.tf, c.session, c.tf, this.deps.now, c.adj);
    const epoch = ++this.epoch;
    this.pause();
    try {
      await probe.prepare(at + 1);
      if (probe.own.bars.length === 0) {
        const first = await firstTime(this.fetchOf(c), c.symbol, c.tf, c.session, this.deps.now());
        if (first !== null && first > at) {
          probe = new ReplayFeed(this.fetchOf(c), c.symbol, c.tf, c.session, c.tf, this.deps.now, c.adj);
          await probe.prepare(first);
        }
      }
    } catch {
      this.events.emit('notice', { key: 'replay.failed' });
      return false;
    }
    if (epoch !== this.epoch) return false;
    const { own } = probe;
    if (own.bars.length === 0) {
      this.events.emit('notice', { key: 'replay.noData' });
      return false;
    }
    let i = own.bars.findIndex((b) => b.time > at) - 1;
    if (i === -2) i = own.bars.length - 1;
    if (i < 0) {
      i = 0;
      this.events.emit('notice', { key: 'replay.early' });
    }
    if (own.end(i) > this.deps.now()) i--;
    if (i < 0) {
      this.events.emit('notice', { key: 'replay.noData' });
      return false;
    }
    const time = own.end(i);
    if (this.on && time < this.time && this.guard && !(await this.guard(time))) return false;
    await this.move(c, { ...(this.state ?? { start: time, grain: '' }), time, all: o.all ?? this.all });
    return true;
  }

  /** Goes on with a replay that has ended or that another device had, exactly where it was. */
  async resume(c: ChartController, s: ReplayState): Promise<void> {
    if (this.on) return;
    this.epoch++;
    await this.move(c, { ...s, time: Math.max(s.time, this.reached?.(s) ?? 0) });
  }

  private async move(c: ChartController, to: Pick<ReplayState, 'time' | 'all' | 'start' | 'grain'>): Promise<void> {
    const from = this.time;
    this.state = { ...to, layout: this.deps.layout(), leader: c.id, symbol: c.symbol, tf: c.tf, grain: this.grainFor(c, to.grain) };
    this.toldCoarse = false;
    this.events.emit('time', { from, to: to.time, jump: true });
    const list = to.all ? this.deps.charts() : [c];
    // Charts that are not part of it any more
    for (const s of [...this.seats.values()]) if (!list.includes(s.c)) this.unseat(s, true);
    for (const x of list) this.seat(x);
    const placed = Promise.all([...this.seats.values()].map((s) => this.place(s, to.time < from)));
    this.moving = placed;
    await placed;
    this.events.emit('changed', undefined);
  }

  /** The last bar of a chart is that of the clock: after a jump, or with another symbol, it takes a request. */
  async settled(c: ChartController): Promise<void> {
    await this.moving;
    if (!c.loading) return;
    await new Promise<void>((done) => {
      const off = c.events.on('status', (x) => {
        if (x.state === 'loading') return;
        off();
        done();
      });
    });
  }

  /** One step back; false when there is none, or the user would rather not. */
  async back(): Promise<boolean> {
    const lead = this.lead();
    if (!this.state || !lead) return false;
    this.pause();
    const epoch = ++this.epoch;
    const { c, feed } = lead;
    const before = (tf: string): Promise<number | null> => stepBefore(this.fetchOf(c), c.symbol, tf, c.session, this.time);
    try {
      // Where there are no small bars the steps were whole ones.
      const to = (await before(feed.grain)) ?? (feed.grain === c.tf ? null : await before(c.tf));
      if (epoch !== this.epoch || !this.state) return false;
      if (to === null) {
        this.events.emit('notice', { key: 'replay.noBack' });
        return false;
      }
      if (this.guard && !(await this.guard(to))) return false;
      await this.move(c, { ...this.state, time: to });
      return true;
    } catch {
      this.events.emit('notice', { key: 'replay.failed' });
      return false;
    }
  }

  /** The account its orders go to from now on. */
  bind(account: string | undefined, since?: number): void {
    if (!this.state || (this.state.account === account && this.state.since === since)) return;
    this.state = { ...this.state, account, since };
    this.events.emit('changed', undefined);
  }

  /** Goes on where a stored replay was; its charts come by themselves through `adopt`. */
  restore(s: ReplayState): void {
    this.state = { ...s };
    this.events.emit('changed', undefined);
  }

  /** A chart was made: does it take part? Called before it loads its bars. */
  adopt(c: ChartController): void {
    const s = this.state;
    if (!s || s.layout !== this.deps.layout() || (!s.all && c.id !== s.leader)) return;
    this.seat(c);
    this.refeed();
  }

  /** A chart went away. */
  release(c: ChartController): void {
    const s = this.seats.get(c.id);
    if (!s || s.c !== c) return;
    s.off.dispose();
    this.seats.delete(c.id);
    if (this.state) this.refeed();
  }

  /** Another layout is open, or the charts it was on are gone: nothing on screen has to do with this replay. */
  tidy(): void {
    if (this.state && this.seats.size === 0) this.finish();
  }

  private fetchOf(c: ChartController): FetchBars {
    const { adj } = c;
    return adj ? (symbol, tf, q) => this.deps.fetch(symbol, tf, { ...q, adj }) : this.deps.fetch;
  }

  private newFeed(c: ChartController): ReplayFeed {
    const s = this.state!;
    const step = s.grain || this.auto;
    // Bars longer than a step are built from bars of a step.
    const grain = intervalSeconds(step) < intervalSeconds(c.tf) ? step : c.tf;
    return new ReplayFeed(this.fetchOf(c), c.symbol, c.tf, c.session, grain, this.deps.now, c.adj);
  }

  private seat(c: ChartController): Seat {
    const old = this.seats.get(c.id);
    if (old?.c === c) return old;
    const session = this;
    const off = new Disposer();
    const seat: Seat = {
      c,
      feed: this.newFeed(c),
      off,
      good: c.data.length > 0 ? { symbol: c.symbol, tf: c.tf, grain: this.grain } : undefined,
      gate: {
        get time() {
          return session.time;
        },
        get open() {
          return seat.feed.open;
        },
        async seal(bars) {
          const { feed } = seat;
          const time = session.time;
          await feed.prepare(time);
          const whole = bars.filter((b) => b.time < time);
          const last = whole.at(-1);
          return last ? [...whole.slice(0, -1), ...feed.until(time, last.time)] : whole;
        },
      },
    };
    const anew = (): void => {
      if (c.symbol === seat.feed.symbol && c.tf === seat.feed.tf && c.session === seat.feed.session && c.adj === seat.feed.adj) return;
      const s = this.state;
      if (s && c.id === s.leader) this.state = { ...s, symbol: c.symbol, tf: c.tf, grain: this.grainFor(c, s.grain) };
      seat.feed = this.newFeed(c);
      // By itself the step suits all charts: another interval of one may change it for the others.
      this.refeed();
      this.events.emit('changed', undefined);
    };
    off.add(
      c.events.on('symbol', anew),
      c.events.on('tf', anew),
      c.events.on('status', (x) => {
        // Time may have gone on while the bars came.
        if (x.state === 'ready') {
          this.show(seat);
          // Only now it is known which day the last bar is.
          if (seat === this.lead()) this.events.emit('changed', undefined);
        }
        if (x.state !== 'loading') this.settle(seat, x.state === 'error' ? x.error : undefined);
      }),
    );
    c.replay = seat.gate;
    this.seats.set(c.id, seat);
    return seat;
  }

  /** An interval the source has no bars of that long ago would leave an empty chart: it stays with the one it had. */
  private settle(s: Seat, error: unknown): void {
    const { c, good } = s;
    if (c.data.length > 0) {
      s.good = { symbol: c.symbol, tf: c.tf, grain: this.grain };
      return;
    }
    // No answer is not an answer: that chart can try again.
    if (error !== undefined && !(error instanceof ApiError && error.status >= 400 && error.status < 500)) return;
    if (!good || good.symbol !== c.symbol || good.tf === c.tf) return;
    const { tf } = c;
    queueMicrotask(() => {
      if (this.seats.get(c.id) !== s || c.tf !== tf || c.symbol !== good.symbol) return;
      this.events.emit('notice', { key: 'replay.noBars', vars: { tf, was: good.tf } });
      void c.setTF(good.tf);
      if (this.lead() === s && good.grain) this.setGrain(good.grain);
    });
  }

  private unseat(s: Seat, reload: boolean): void {
    s.off.dispose();
    this.seats.delete(s.c.id);
    s.c.replay = null;
    s.c.data.setCutoff(null);
    if (reload) void s.c.reload(true);
  }

  /** Brings a chart to the time of the clock after a jump. */
  private async place(s: Seat, back = false): Promise<void> {
    const { c } = s;
    const bars = c.data.allSourceBars();
    s.feed = this.newFeed(c);
    const near = bars.length > 0 && bars[0].time < this.time && (back || bars[bars.length - 1].time >= this.time);
    const epoch = this.epoch;
    if (near) {
      await s.feed.prepare(this.time).catch(() => undefined);
      if (epoch !== this.epoch) return;
      // Bars after the cut are taken away; the last one may have to shrink.
      c.data.setCutoff(this.time);
      const last = c.data.allSourceBars().at(-1);
      const now = last && s.feed.until(this.time, last.time)[0];
      if (now) c.data.applyLive(now);
      if (!last || now) {
        // What was computed with the bars that are gone goes too.
        c.events.emit('status', { state: 'loading' });
        c.events.emit('status', { state: 'ready' });
        this.reveal(c);
        return;
      }
    }
    await c.reload(true);
    this.reveal(c);
  }

  /** Puts the last bar where the ones to come have room. */
  private reveal(c: ChartController): void {
    const r = c.lwc.timeScale().getVisibleLogicalRange();
    const n = c.data.length;
    if (!r || n === 0) return;
    const width = r.to - r.from;
    if (n - 1 >= r.from + width * 0.3 && n - 1 <= r.to - width * 0.08) return;
    c.quietly(() => c.lwc.timeScale().setVisibleLogicalRange({ from: n - 1 - width * 0.78, to: n - 1 + width * 0.22 }));
  }

  /** Gives a chart the bars up to the present that it does not have. */
  private show(s: Seat): void {
    const { data } = s.c;
    const last = data.allSourceBars().at(-1);
    if (!last || data.hasNewer) return;
    data.setCutoff(this.time);
    const bars = s.feed.until(this.time, last.time);
    if (bars.length > 3) data.append(bars);
    else for (const b of bars) if (!same(b, data.allSourceBars().at(-1))) data.applyLive(b);
  }

  // --- Moving on --------------------------------------------------------------------

  /** One step; false at the end. A step that is under way is not started twice. */
  step(): Promise<boolean> {
    this.stepping ??= this.advance().finally(() => (this.stepping = null));
    return this.stepping;
  }

  private async advance(): Promise<boolean> {
    const lead = this.lead();
    if (!this.state || !lead) return false;
    // Its first bars are not there yet.
    if (lead.c.data.length === 0) return true;
    const { epoch } = this;
    const from = this.time;
    const seats = [...this.seats.values()];
    try {
      await Promise.all(seats.map((s) => s.feed.ensure(from)));
    } catch {
      if (epoch === this.epoch) {
        this.pause();
        this.events.emit('notice', { key: 'replay.failed' });
      }
      return false;
    }
    if (epoch !== this.epoch || !this.state) return false;
    const next = lead.feed.nextTime(from);
    // While the leader's market is closed another may go on for more bars than were fetched ahead.
    if (next) await Promise.all(seats.map((s) => s.feed.reach(next.time).catch(() => undefined)));
    if (epoch !== this.epoch || !this.state) return false;
    if (!next) {
      this.pause();
      this.events.emit('notice', { key: 'replay.end' });
      return false;
    }
    if (next.coarse && !this.toldCoarse) {
      this.toldCoarse = true;
      this.events.emit('notice', { key: 'replay.coarse', vars: { tf: lead.feed.grain } });
    }
    this.state = { ...this.state, time: next.time };
    for (const s of seats) if (this.seats.get(s.c.id) === s) this.show(s);
    this.events.emit('time', { from, to: next.time, jump: false });
    return true;
  }

  play(): void {
    if (!this.on || this.running) return;
    this.running = true;
    this.events.emit('changed', undefined);
    let due = performance.now();
    const tick = async (): Promise<void> => {
      this.timer = null;
      const ok = await this.step();
      if (!ok) return this.pause();
      if (!this.running) return;
      due = Math.max(due + 1000 / this.rate, performance.now() - 200);
      this.timer = setTimeout(() => void tick(), Math.max(0, due - performance.now()));
    };
    void tick();
  }

  pause(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.running) return;
    this.running = false;
    this.events.emit('changed', undefined);
  }

  setSpeed(n: number): void {
    this.rate = n;
    if (this.running) {
      // At a tenth of a step a second the old wait would be long.
      this.pause();
      this.play();
    }
    this.events.emit('changed', undefined);
  }

  /** '' for whole bars. */
  setGrain(grain: string): void {
    if (!this.state) return;
    this.state = { ...this.state, grain };
    this.toldCoarse = false;
    this.refeed();
    this.events.emit('changed', undefined);
  }

  private grainFor(c: ChartController, wanted: string): string {
    return wanted && grainsOf(c.tf).includes(wanted) ? wanted : '';
  }

  /** The size of a step changed: other small bars are needed. */
  private refeed(): void {
    for (const s of this.seats.values()) {
      const feed = this.newFeed(s.c);
      if (feed.grain === s.feed.grain && feed.tf === s.feed.tf && feed.symbol === s.feed.symbol) continue;
      feed.open = s.feed.open;
      s.feed = feed;
    }
  }

  async setAll(all: boolean): Promise<void> {
    const lead = this.leader();
    if (!this.state || !lead) return;
    this.state = { ...this.state, all };
    if (all) {
      const fresh = this.deps.charts().filter((c) => !this.seats.has(c.id)).map((c) => this.seat(c));
      this.refeed();
      await Promise.all(fresh.map((s) => this.place(s)));
    } else {
      for (const s of [...this.seats.values()]) if (s.c !== lead) this.unseat(s, true);
      this.refeed();
    }
    this.events.emit('changed', undefined);
  }

  /** Back to the present. False when the user would rather not. */
  async exit(): Promise<boolean> {
    if (!this.on) return true;
    this.pause();
    if (this.guard && !(await this.guard(null))) return false;
    const seats = [...this.seats.values()];
    this.finish();
    for (const s of seats) this.unseat(s, true);
    return true;
  }

  private finish(): void {
    this.epoch++;
    this.pause();
    const from = this.time;
    this.state = null;
    this.events.emit('time', { from, to: 0, jump: true });
    this.events.emit('changed', undefined);
  }

  /** The smallest bars of a chart's symbol between two times. */
  steps(c: ChartController, from: number, to: number): { size: number; bars: Bar[] } {
    return this.seats.get(c.id)?.feed.steps(from, to) ?? { size: 60, bars: [] };
  }
}

const same = (a: Bar, b: Bar | undefined): boolean =>
  b !== undefined && a.time === b.time && a.close === b.close && a.high === b.high && a.low === b.low && a.volume === b.volume;
