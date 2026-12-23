import { isIntraday, readInterval, zoneOffset, type Zone } from '../core/time';
import type { Bar, Session, SymbolInfo } from '../net/types';

export type Phase = 'regular' | 'pre' | 'post' | 'closed';

export interface Window {
  from: number;
  to: number;
  /** Days since 1970 of the trading day it belongs to */
  day: number;
}

type Hours = Pick<SymbolInfo, 'hours' | 'kind' | 'timezone' | 'symbol'>;

const DAY = 86_400;
const weekday = (day: number): number => (((day + 4) % 7) + 7) % 7;
const dayOf = (y: number, month: number, d: number): number => Date.UTC(y, month - 1, d) / 1000 / DAY;
/** The n-th (or, from the end, last) given weekday of a month */
const nth = (y: number, month: number, wd: number, n: number): number => {
  const first = dayOf(y, month, 1);
  return first + ((wd - weekday(first) + 7) % 7) + (n - 1) * 7;
};
const last = (y: number, month: number, wd: number): number => {
  const end = Date.UTC(y, month, 0) / 1000 / DAY;
  return end - ((weekday(end) - wd + 7) % 7);
};

/** Easter Sunday (Gregorian, after Butcher). */
function easter(y: number): number {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - Math.floor(b / 4) - g + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 19 * l) / 433);
  const month = Math.floor((h + l - 7 * m + 90) / 25);
  return dayOf(y, month, (h + l - 7 * m + 33 * month + 19) % 32);
}

const calendars = new Map<number, { closed: Set<number>; early: Set<number> }>();

/** Full holidays and 13:00 closes of the US stock exchanges by their standing rules; one-off closures are not in it. */
export function usCalendar(y: number): { closed: Set<number>; early: Set<number> } {
  let cal = calendars.get(y);
  if (cal) return cal;
  // A holiday on a Saturday is kept on Friday, one on a Sunday on Monday.
  const observed = (d: number): number => d + (weekday(d) === 6 ? -1 : weekday(d) === 0 ? 1 : 0);
  const newYear = dayOf(y, 1, 1);
  const thanksgiving = nth(y, 11, 4, 4);
  const july4 = dayOf(y, 7, 4);
  const christmas = dayOf(y, 12, 25);
  const closed = new Set([
    // On a Saturday it is not made up for: the Friday is the last day of the year.
    ...(weekday(newYear) === 6 ? [] : [observed(newYear)]),
    nth(y, 1, 1, 3),
    nth(y, 2, 1, 3),
    easter(y) - 2,
    last(y, 5, 1),
    ...(y >= 2022 ? [observed(dayOf(y, 6, 19))] : []),
    observed(july4),
    nth(y, 9, 1, 1),
    thanksgiving,
    observed(christmas),
  ]);
  const early = new Set([july4 - 1, thanksgiving + 1, christmas - 1].filter((d) => weekday(d) > 0 && weekday(d) < 6 && !closed.has(d)));
  cal = { closed, early };
  calendars.set(y, cal);
  return cal;
}

const seconds = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 3600 + m * 60;
};

/** Trading hours of a market as spans of time. */
export class SessionClock {
  readonly known: boolean;
  private readonly zone: Zone;
  private readonly us: boolean;
  private readonly cache = new Map<string, Window[]>();

  constructor(private readonly info: Hours | null) {
    this.zone = info?.timezone ?? 'UTC';
    const h = info?.hours;
    this.known = h !== undefined && (h.allDay || h.regular.some(([a, b]) => Boolean(a && b)));
    this.us = info?.kind === 'stock' && this.zone === 'America/New_York';
  }

  dayAt = (sec: number): number => Math.floor((sec + zoneOffset(this.zone, sec)) / DAY);

  private utc(day: number, clock: number): number {
    const wall = day * DAY + clock;
    // The offset is that of the moment itself, which a first guess finds.
    const guess = wall - zoneOffset(this.zone, wall);
    return wall - zoneOffset(this.zone, guess);
  }

  /** The spans of one trading day, in order. */
  on(day: number, kind: 'regular' | 'extended'): Window[] {
    const key = `${day}${kind}`;
    const known = this.cache.get(key);
    if (known) return known;
    const out = this.build(day, kind);
    if (this.cache.size > 4000) this.cache.clear();
    this.cache.set(key, out);
    return out;
  }

  private build(day: number, kind: 'regular' | 'extended'): Window[] {
    const h = this.info?.hours;
    if (!h || !this.known) return [];
    const wd = weekday(day);
    if (!h.weekend && (wd === 0 || wd === 6)) return [];
    if (this.us && usCalendar(new Date(day * DAY * 1000).getUTCFullYear()).closed.has(day)) return [];
    if (h.allDay && kind === 'regular' && h.regular.length === 0) return [{ from: this.utc(day, 0), to: this.utc(day + 1, 0), day }];
    const early = this.us && usCalendar(new Date(day * DAY * 1000).getUTCFullYear()).early.has(day);
    return h[kind]
      .filter(([a, b]) => a && b)
      .map(([a, b]) => {
        let [from, to] = [seconds(a), seconds(b)];
        // On a short day trading ends at 13:00 and late trading at 17:00.
        if (early && to === 16 * 3600) to = 13 * 3600;
        else if (early && from === 16 * 3600) [from, to] = [13 * 3600, 17 * 3600];
        // Overnight: the day it is named after is the one it ends on.
        return { from: this.utc(to <= from ? day - 1 : day, from), to: this.utc(day, to), day };
      })
      .sort((a, b) => a.from - b.from);
  }

  private around(sec: number, kind: 'regular' | 'extended'): Window | undefined {
    const day = this.dayAt(sec);
    return [day, day + 1].flatMap((d) => this.on(d, kind)).find((w) => sec >= w.from && sec < w.to);
  }

  phase(sec: number): Phase {
    if (!this.known || this.around(sec, 'regular')) return 'regular';
    const ext = this.around(sec, 'extended');
    if (!ext) return 'closed';
    const regular = this.on(ext.day, 'regular');
    return regular.length > 0 && sec >= regular[regular.length - 1].to ? 'post' : 'pre';
  }

  /** When trading that is going on at `sec` stops, breaks between adjoining spans not counted. */
  private stop(sec: number, session: Session): number | null {
    const kinds = session === 'eth' ? (['extended', 'regular'] as const) : (['regular'] as const);
    let end: number | null = null;
    for (let at = sec, n = 0; n < 6; n++) {
      const w = kinds.map((k) => this.around(at, k)).filter((x) => x !== undefined).sort((a, b) => b.to - a.to)[0];
      if (!w) break;
      end = at = w.to;
    }
    return end;
  }

  /** When the bar that opened at `start` is finished; null when trading was not going on then. */
  barEnd(start: number, tf: string, session: Session = 'rth'): number | null {
    const iv = readInterval(tf);
    if (!iv) return null;
    const unit = { s: 1, m: 60, h: 3600 }[iv.unit as string];
    if (unit) {
      const end = start + iv.n * unit;
      if (!this.known) return end;
      const stop = this.stop(start, session);
      return stop === null ? null : Math.min(end, stop);
    }
    // Days and longer end with the last regular close of their span.
    if (!this.known) return iv.unit === 'D' ? start + iv.n * DAY : null;
    const first = this.dayAt(start);
    // An overnight session opens on the evening before the day it belongs to.
    const day = this.on(first, 'regular').length === 0 && this.on(first + 1, 'regular').length > 0 ? first + 1 : first;
    let to = day;
    if (iv.unit === 'D') {
      // Bars of several days count trading days.
      for (let n = 1, guard = 0; n < iv.n && guard < iv.n * 3 + 10; guard++) if (this.on(++to, 'regular').length > 0) n++;
    } else if (iv.unit === 'W') to = day - ((weekday(day) + 6) % 7) + 7 * iv.n - 1;
    else {
      const d = new Date(day * DAY * 1000);
      to = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + iv.n, 0) / 1000 / DAY;
    }
    for (let d = to; d >= day; d--) {
      const w = this.on(d, 'regular').at(-1);
      if (w) return w.to;
    }
    return null;
  }

  /** The next regular opening after `sec`. */
  nextOpen(sec: number): number | null {
    for (let d = this.dayAt(sec), n = 0; n < 12; n++, d++) {
      const w = this.on(d, 'regular').find((x) => x.from > sec);
      if (w) return w.from;
    }
    return null;
  }
}

/** '04:59', '1:04:59', '2d 03h'; null when the time is over. */
export function countdownText(end: number | null, now: number): string | null {
  const left = end === null ? 0 : Math.ceil(end - now);
  if (left <= 0) return null;
  const two = (n: number): string => String(n).padStart(2, '0');
  if (left >= DAY) return `${Math.floor(left / DAY)}d ${two(Math.floor((left % DAY) / 3600))}h`;
  const h = Math.floor(left / 3600);
  return `${h > 0 ? `${h}:` : ''}${two(Math.floor(left / 60) % 60)}:${two(left % 60)}`;
}

const clocks = new WeakMap<object, SessionClock>();
const unknown = new SessionClock(null);

/** One clock per symbol info, so its days are worked out once. */
export function clockOf(info: Hours | null): SessionClock {
  if (!info) return unknown;
  let c = clocks.get(info);
  if (!c) clocks.set(info, (c = new SessionClock(info)));
  return c;
}

type Closed = Pick<Bar, 'time' | 'close'>;

/** Last regular close of a trading day before the newest bar's; longer bars: the close of the bar before. */
export function previousClose(bars: readonly Closed[], tf: string, clock: SessionClock): number | null {
  if (!isIntraday(tf)) return bars.at(-2)?.close ?? null;
  const last = bars.at(-1);
  if (!last) return null;
  const today = clock.dayAt(last.time);
  let any: number | null = null;
  for (let i = bars.length - 2; i >= 0; i--) {
    const day = clock.dayAt(bars[i].time);
    if (day === today) continue;
    any ??= bars[i].close;
    if (clock.phase(bars[i].time) === 'regular') return bars[i].close;
    // Two days without a regular bar: hours that do not fit the data.
    if (day < today - 5) break;
  }
  return any;
}
