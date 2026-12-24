import { clockOf, type SessionClock } from '../chart/sessions';
import type { SymbolInfo } from '../net/types';

const DAY = 86_400;
const FAR = 60_000;

/** What a tool may know of the market of a chart. */
export interface Market {
  days: TradingDays;
  /** Units of one contract of an option */
  contract: number;
  /** What one point of price of one contract is worth: 50 for ES, 1 for a share */
  point: number;
}

/** Counts time as a market does: nights, weekends and holidays do not pass, a day is as long as its trading. */
export class TradingDays {
  /** Trading days from `base` up to and with a day, one list for each direction */
  private readonly later: number[] = [];
  private readonly earlier: number[] = [];
  private base: number | null = null;

  constructor(
    private readonly clock: SessionClock,
    /** Trades on every day of the week */
    private readonly always: boolean,
  ) {}

  /** Trading days in a year */
  get aYear(): number {
    return this.always ? 365 : 252;
  }

  dayAt = (sec: number): number => this.clock.dayAt(sec);

  isOpen(day: number): boolean {
    if (this.clock.known) return this.clock.on(day, 'regular').length > 0;
    return this.always || (((day + 3) % 7) + 7) % 7 < 5;
  }

  /** What part of a day's trading is over; 0 for a day without */
  private part(day: number, sec: number): number {
    if (!this.isOpen(day)) return 0;
    if (!this.clock.known) return Math.max(0, Math.min(1, sec / DAY - day));
    const spans = this.clock.on(day, 'regular');
    let [all, gone] = [0, 0];
    for (const { from, to } of spans) {
      all += to - from;
      gone += Math.max(0, Math.min(to, sec) - from);
    }
    return all > 0 ? gone / all : 0;
  }

  /** Trading days from a fixed day up to and with this one */
  private upTo(day: number): number {
    this.base ??= day;
    const n = day - this.base;
    // Nothing is counted for centuries: only a damaged drawing lies there.
    if (Math.abs(n) > FAR) return Math.round((n * this.aYear) / 365);
    const list = n >= 0 ? this.later : this.earlier;
    for (let i = list.length; i <= Math.abs(n); i++) {
      if (n >= 0) list.push((list[i - 1] ?? 0) + (this.isOpen(this.base + i) ? 1 : 0));
      // The days after it, up to the fixed one, are taken away again.
      else list.push(i === 0 ? (this.isOpen(this.base) ? 1 : 0) : list[i - 1] - (this.isOpen(this.base - i + 1) ? 1 : 0));
    }
    return list[Math.abs(n)];
  }

  private at(sec: number): number {
    const day = this.dayAt(sec);
    // An overnight session begins on the evening before its day.
    return this.upTo(day - 1) + this.part(day, sec) + this.part(day + 1, sec);
  }

  /** Trading days from one time to another, with parts of them */
  between = (from: number, to: number): number => this.at(to) - this.at(from);

  /** The first day whose trading is still to come or going on; an hour more or less is a change of the clocks. */
  private next(sec: number): number {
    const day = this.dayAt(sec);
    const end = this.clock.known ? this.clock.on(day, 'regular').at(-1)?.to : undefined;
    return end !== undefined && end <= sec + 3600 ? day + 1 : day;
  }
  /** Whole trading days from the start of one daily bar to that of another */
  whole = (from: number, to: number): number => this.upTo(this.next(to) - 1) - this.upTo(this.next(from) - 1);

  /** When options of that day end: with its trading, and coins at 08:00 UTC, as their exchanges have it */
  private endOf(day: number): number {
    if (this.always) return day * DAY + 8 * 3600;
    return this.clock.known ? (this.clock.on(day, 'regular').at(-1)?.to ?? day * DAY) : day * DAY + 21 * 3600;
  }

  /** The end of trading on the day of a time; on a day without, that of the last one before */
  closing(sec: number): number {
    let day = this.dayAt(sec);
    if (!this.always && this.part(day + 1, sec) > 0) day++;
    for (let n = 0; n < 15 && !this.isOpen(day); n++) day--;
    return this.endOf(day);
  }

  /** The end of the n-th trading day after a time */
  after(sec: number, n: number): number {
    let day = this.dayAt(sec);
    for (let left = Math.max(1, Math.round(n)), guard = 0; left > 0 && guard < 20_000; guard++) if (this.isOpen(++day)) left--;
    return this.endOf(day);
  }

  /** '2027-01-15' in the zone of the exchange */
  dateOf(sec: number): string {
    return new Date(this.dayAt(sec) * DAY * 1000).toISOString().slice(0, 10);
  }
  closingOn(date: string): number | null {
    const ms = Date.parse(`${date}T00:00:00Z`);
    if (!Number.isFinite(ms)) return null;
    let day = Math.floor(ms / 1000 / DAY);
    for (let n = 0; n < 15 && !this.isOpen(day); n++) day--;
    return this.endOf(day);
  }
}

const known = new WeakMap<object, Market>();
const make = (info: SymbolInfo | null): Market => {
  const always = !info || info.kind === 'crypto' || (info.hours?.weekend ?? false);
  return { days: new TradingDays(clockOf(info), always), contract: always ? 1 : 100, point: info?.point ?? 1 };
};
const unknown = make(null);

export function marketOf(info: SymbolInfo | null): Market {
  if (!info) return unknown;
  let m = known.get(info);
  if (!m) known.set(info, (m = make(info)));
  return m;
}
