import { isIntraday, readInterval } from '../core/time';
import type { Session, SymbolInfo } from '../net/types';
import type { ChartData } from './data';
import { clockOf, type SessionClock } from './sessions';

const DAY = 86_400;
/** Days are counted one by one up to here; only a damaged drawing lies further away. */
const FAR = 20_000;
/** Times rounded to seconds, and sources that stamp a bar a little late */
const EPS = 0.02;

/** The bars of a stretch of time, numbered from any beginning, and when each opens */
interface Grid {
  place(sec: number): number | null;
  timeAt(place: number): number | null;
}

/** Counts things that days have a number of, from a fixed day into both directions. */
class DayCount {
  private readonly later: number[] = [];
  private readonly earlier: number[] = [0];

  constructor(
    private readonly base: number,
    private readonly of: (day: number) => number,
  ) {}

  /** How many there are from the fixed day up to the beginning of this one; negative before it. */
  before(day: number): number | null {
    const n = day - this.base;
    if (Math.abs(n) > FAR) return null;
    if (n <= 0) {
      for (let i = this.earlier.length; i <= -n; i++) this.earlier.push(this.earlier[i - 1] - this.of(this.base - i));
      return this.earlier[-n];
    }
    for (let i = this.later.length; i < n; i++) this.later.push((this.later[i - 1] ?? 0) + this.of(this.base + i));
    return this.later[n - 1];
  }

  /** The day the k-th of them is in */
  dayOf(k: number): number | null {
    const way = k < 0 ? -1 : 1;
    let [near, far] = [0, 16];
    const inside = (n: number): boolean | null => {
      const at = this.before(this.base + way * n);
      return at === null ? null : way > 0 ? at > k : at <= k;
    };
    for (let hit = inside(far); !hit; hit = inside(far)) {
      if (hit === null || far >= FAR) return null;
      near = far;
      far = Math.min(FAR, far * 2);
    }
    while (far - near > 1) {
      const m = (near + far) >> 1;
      if (inside(m)) far = m;
      else near = m;
    }
    return way > 0 ? this.base + far - 1 : this.base - far;
  }
}

/** Minutes, hours and seconds: whole steps from the opening of a day, those in a break left out. */
class Steps implements Grid {
  private readonly count: DayCount;

  constructor(
    private readonly clock: SessionClock,
    private readonly step: number,
    private readonly session: Session,
    ref: number,
  ) {
    this.count = new DayCount(clock.dayAt(ref), (d) => this.cells(d).reduce((n, [a, b]) => n + b - a, 0));
  }

  private windows(day: number): Array<{ from: number; to: number }> {
    const regular = this.clock.on(day, 'regular');
    if (regular.length === 0) return [];
    return this.session === 'eth' ? [...regular, ...this.clock.on(day, 'extended')].sort((a, b) => a.from - b.from) : regular;
  }

  /** Runs of steps with trading in them */
  private cells(day: number): Array<[number, number]> {
    const w = this.windows(day);
    let end = 0;
    return w.map(({ from, to }): [number, number] => {
      const a = Math.max(end, Math.floor((from - w[0].from) / this.step));
      end = Math.max(a, Math.ceil((to - w[0].from) / this.step));
      return [a, end];
    });
  }

  private opens(day: number): number | undefined {
    return this.windows(day)[0]?.from;
  }

  /** Number of the bar that opened last at that time */
  private at(sec: number): number | null {
    // An overnight session opens on the evening before its day.
    let day = this.clock.dayAt(sec) + 1;
    for (let n = 0; !((this.opens(day) ?? Infinity) <= sec); n++, day--) if (n > 15) return null;
    const k = Math.floor((sec - (this.opens(day) ?? 0)) / this.step);
    const before = this.count.before(day);
    return before === null ? null : before - 1 + this.cells(day).reduce((n, [a, b]) => n + Math.max(0, Math.min(b, k + 1) - a), 0);
  }

  private open(n: number): number | null {
    const day = this.count.dayOf(n);
    if (day === null) return null;
    let left = n - (this.count.before(day) ?? 0);
    for (const [a, b] of this.cells(day)) {
      if (left < b - a) return (this.opens(day) ?? 0) + (a + left) * this.step;
      left -= b - a;
    }
    return null;
  }

  place = (sec: number): number | null => between(this.at(sec), sec, (n) => this.open(n));
  timeAt = (place: number): number | null => within(place, (n) => this.open(n));
}

/** Days, weeks and months. Several days in one bar are trading days, counted from a bar that is there. */
class Periods implements Grid {
  private readonly days: DayCount;
  private readonly label: (day: number) => number;
  private readonly from: number;

  constructor(
    private readonly clock: SessionClock,
    private readonly n: number,
    private readonly unit: 'D' | 'W' | 'M',
    private readonly always: boolean,
    ref: number,
  ) {
    const day = clock.dayAt(ref);
    const open = clock.on(day, 'regular')[0]?.from;
    // A source stamps its days with the opening, with midnight there, or with midnight UTC.
    if (open === ref) this.label = (d) => clock.on(d, 'regular')[0]?.from ?? clock.utc(d, 0);
    else if (ref % DAY === 0) this.label = (d) => d * DAY;
    else this.label = (d) => clock.utc(d, ref - clock.utc(day, 0));
    const first = open !== ref && ref % DAY === 0 ? ref / DAY : day;
    this.days = new DayCount(first, (d) => (this.trades(d) ? 1 : 0));
    this.from = unit === 'D' ? 0 : this.period(first);
  }

  private trades(day: number): boolean {
    return this.always || this.clock.on(day, 'regular').length > 0;
  }

  private period(day: number): number {
    if (this.unit === 'W') return Math.floor((day + 3) / 7);
    const d = new Date(day * DAY * 1000);
    return d.getUTCFullYear() * 12 + d.getUTCMonth();
  }

  private open(k: number): number | null {
    if (this.unit === 'D') {
      const day = this.days.dayOf(k * this.n);
      return day === null ? null : this.label(day);
    }
    const p = this.from + k * this.n;
    let day = this.unit === 'W' ? p * 7 - 3 : Date.UTC(Math.floor(p / 12), p - Math.floor(p / 12) * 12, 1) / 1000 / DAY;
    for (let i = 0; i < 10 && !this.trades(day); i++) day++;
    return this.label(day);
  }

  private at(sec: number): number | null {
    let day = this.clock.dayAt(sec) + 1;
    while (this.label(day) > sec) day--;
    if (this.unit !== 'D') return Math.floor((this.period(day) - this.from) / this.n);
    const trading = this.days.before(day + 1);
    return trading === null ? null : Math.floor((trading - 1) / this.n);
  }

  place = (sec: number): number | null => between(this.at(sec), sec, (n) => this.open(n));
  timeAt = (place: number): number | null => within(place, (n) => this.open(n));
}

/** The number of a bar and how much of the way to the next one is gone; nights and weekends belong to the bar before them. */
function between(n: number | null, sec: number, open: (n: number) => number | null): number | null {
  if (n === null) return null;
  const [a, b] = [open(n), open(n + 1)];
  return a === null || b === null ? null : n + Math.max(0, Math.min(1, (sec - a) / (b - a)));
}

function within(place: number, open: (n: number) => number | null): number | null {
  const n = Math.floor(place);
  const a = open(n);
  if (a === null || place === n) return a;
  const b = open(n + 1);
  return b === null ? null : a + (place - n) * (b - a);
}

/**
 * Where bars open that are not on the chart: those still to come, and those older than the first. Counted by the
 * hours of the market, so that a line keeps its slope when they come, and on any interval passes the same prices.
 */
export class Openings {
  private constructor(private readonly grid: Grid) {}

  /** Null where time passes without breaks, or nothing is known of the breaks: bars then follow at their usual distance. */
  static of(info: SymbolInfo | null, tf: string, session: Session | undefined, ref: number): Openings | null {
    const iv = readInterval(tf);
    const clock = clockOf(info);
    if (!info || !iv) return null;
    const always = info.kind === 'crypto' || (info.hours?.weekend === true && info.hours.allDay);
    if (isIntraday(tf)) {
      if (always || !clock.known) return null;
      return new Openings(new Steps(clock, iv.n * { s: 1, m: 60, h: 3600 }[iv.unit as 's' | 'm' | 'h'], session ?? info.defaultSession ?? 'rth', ref));
    }
    if (!always && !clock.known) return null;
    return new Openings(new Periods(clock, iv.n, iv.unit as 'D' | 'W' | 'M', always, ref));
  }

  /** Bars from the one that opened at `bar` to a time, with parts of the last one; null when too far away */
  from(bar: number, sec: number): number | null {
    const [a, b] = [this.grid.place(bar), this.grid.place(sec)];
    return a === null || b === null ? null : b - Math.floor(a + EPS);
  }

  /** The time so many bars after (or before) the one that opened at `bar` */
  after(bar: number, n: number): number | null {
    const a = this.grid.place(bar);
    return a === null ? null : this.grid.timeAt(Math.floor(a + EPS) + n);
  }
}

interface Shown {
  readonly data: ChartData;
  readonly info: SymbolInfo | null;
  readonly tf: string;
  readonly session: Session | undefined;
  readonly stale: boolean;
  typeDef(): { id: string; transform?: unknown };
}

/** Bars of a price step or a turn, not of a stretch of time */
const uneven = (c: Shown): boolean => c.typeDef().transform !== undefined && c.typeDef().id !== 'heikin';

/** Counts bars outside of the loaded ones; null where only their usual spacing tells. */
export interface Beyond {
  /** Bars from the first or the last one to a time outside of them */
  from(bar: number, sec: number): number | null;
  /** The time so many bars after (or, below zero, before) one of them */
  after(bar: number, by: number): number | null;
}

/** Remembers places: every drawing asks for its own in every frame. */
export function beyond(openings: () => Openings | null): Beyond {
  let of: Openings | null = null;
  const places = new Map<number, { bar: number; n: number | null }>();
  return {
    from(bar, sec) {
      const now = openings();
      if (!now) return null;
      if (now !== of || places.size > 5000) places.clear();
      of = now;
      let place = places.get(sec);
      if (place?.bar !== bar) places.set(sec, (place = { bar, n: now.from(bar, sec) }));
      return place.n;
    },
    after: (bar, by) => openings()?.after(bar, by) ?? null,
  };
}

/** The openings that go with the bars on a chart; while others are on their way still those of the ones it shows. */
export function openingsOf(c: Shown): Beyond {
  let of: { tf: string; session: Session | undefined } | null = c.stale ? null : { tf: c.tf, session: c.session };
  let known: { info: SymbolInfo | null; openings: Openings | null } | null = null;
  c.data.events.on('change', ({ reason }) => {
    if (reason === 'live' || reason === 'older' || reason === 'newer') return;
    if (reason === 'load') of = { tf: c.tf, session: c.session };
    known = null;
  });
  return beyond(() => {
    const { last } = c.data;
    if (!of || !last || uneven(c)) return null;
    if (known?.info !== c.info) known = null;
    known ??= { info: c.info, openings: Openings.of(c.info, of.tf, of.session, last.srcFrom) };
    return known.openings;
  });
}
