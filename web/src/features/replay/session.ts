import type { ChartController } from '../../chart/controller';
import type { ReplayGate } from '../../chart/loader';
import type { ChartPlugin } from '../../chart/plugins';
import { Disposer, Emitter } from '../../core/events';
import { intervalSeconds } from '../../core/time';
import type { Bar } from '../../net/types';
import { firstTime, grainsOf, ReplayFeed, type FetchBars } from './feed';

export const SPEEDS = [10, 7, 5, 3, 1, 0.5, 0.3, 0.2, 0.1] as const;

/** Everything needed to go on after a reload. */
export interface ReplayState {
  layout: string;
  /** Id of the chart whose bars are the steps */
  leader: string;
  all: boolean;
  symbol: string;
  tf: string;
  time: number;
  start: number;
  /** Interval of a step, '' for whole bars of the leader */
  grain: string;
}

export interface ReplayEvents {
  /** On, off, playing, speed, interval, which charts */
  changed: void;
  /** The present moved from one time to another */
  time: { from: number; to: number; jump: boolean };
  notice: { key: string; vars?: Record<string, string | number> };
}

interface Seat {
  c: ChartController;
  feed: ReplayFeed;
  gate: ReplayGate;
  off: Disposer;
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
  /** Asked before the replay goes back in time or ends: orders may be in the way. */
  guard: ((to: number | null) => Promise<boolean>) | null = null;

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
    const from = this.time;
    const all = o.all ?? this.all;
    const again = this.on;
    this.state = { layout: this.deps.layout(), leader: c.id, all, symbol: c.symbol, tf: c.tf, time, start: again ? this.state!.start : time, grain: this.grainFor(c, this.grain) };
    this.toldCoarse = false;
    this.events.emit('time', { from, to: time, jump: true });
    for (const x of all ? this.deps.charts() : [c]) this.seat(x);
    // Charts that are not part of it any more
    for (const s of [...this.seats.values()]) if (!all && s.c !== c) this.unseat(s, true);
    await Promise.all([...this.seats.values()].map((s) => this.place(s)));
    this.events.emit('changed', undefined);
    return true;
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
  }

  /** A chart went away. */
  release(c: ChartController): void {
    const s = this.seats.get(c.id);
    if (!s || s.c !== c) return;
    s.off.dispose();
    this.seats.delete(c.id);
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
    const step = s.grain || s.tf;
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
      seat.feed = this.newFeed(c);
      const s = this.state;
      if (!s || c.id !== s.leader) return;
      this.state = { ...s, symbol: c.symbol, tf: c.tf, grain: this.grainFor(c, s.grain) };
      this.refeed();
      this.events.emit('changed', undefined);
    };
    off.add(
      c.events.on('symbol', anew),
      c.events.on('tf', anew),
      c.events.on('status', (x) => {
        // Time may have gone on while the bars came.
        if (x.state === 'ready') this.show(seat);
      }),
    );
    c.replay = seat.gate;
    this.seats.set(c.id, seat);
    return seat;
  }

  private unseat(s: Seat, reload: boolean): void {
    s.off.dispose();
    this.seats.delete(s.c.id);
    s.c.replay = null;
    s.c.data.setCutoff(null);
    if (reload) void s.c.reload(true);
  }

  /** Brings a chart to the time of the clock after a jump. */
  private async place(s: Seat): Promise<void> {
    const { c } = s;
    const bars = c.data.allSourceBars();
    s.feed = this.newFeed(c);
    const near = bars.length > 0 && bars[0].time < this.time && bars[bars.length - 1].time >= this.time;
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
      const fresh = this.deps.charts().filter((c) => !this.seats.has(c.id));
      await Promise.all(fresh.map((c) => this.place(this.seat(c))));
    } else for (const s of [...this.seats.values()]) if (s.c !== lead) this.unseat(s, true);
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

export class ReplayPlugin implements ChartPlugin {
  readonly id = 'replay';
  constructor(private readonly session: ReplaySession) {}
  attach(c: ChartController): () => void {
    this.session.adopt(c);
    return () => this.session.release(c);
  }
}
