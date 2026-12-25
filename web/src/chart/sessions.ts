import { isIntraday, zoneOffset, type Zone } from '../core/time';
import type { Bar, Calendar, SymbolInfo } from '../net/types';

export type Phase = 'regular' | 'pre' | 'post' | 'closed';

export interface Window {
  from: number;
  to: number;
  /** Until when it is sure that there is trading; before `to` on short days whose last minute is not known */
  sure: number;
  /** Days since 1970 of the trading day it belongs to */
  day: number;
}

type Hours = Pick<SymbolInfo, 'hours' | 'kind' | 'timezone' | 'symbol'>;

export const DAY = 86_400;
export const weekday = (day: number): number => (((day + 4) % 7) + 7) % 7;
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

const calendars = new Map<number, { closed: Set<number>; early: Set<number>; shut: Set<number> }>();

/** Thanksgiving: the fourth Thursday of November, before 1939 the last one, and the last but one in the three years between. */
const thanksgivingOf = (y: number): number => (y >= 1942 ? nth(y, 11, 4, 4) : last(y, 11, 4) - (y < 1939 ? 0 : 7));

/**
 * Full holidays of the US stock exchanges by the rules of the year, and 13:00 closes by those of today; one-off closures are not
 * in it. The same rules as `usHoliday` of the server (market/uscalendar.go); nyse-closed.txt there holds both to the days since 1928.
 */
export function usCalendar(y: number): { closed: Set<number>; early: Set<number>; shut: Set<number> } {
  let cal = calendars.get(y);
  if (cal) return cal;
  // One on a Sunday is kept on Monday, one on a Saturday on Friday, but not before the year `fridays`.
  const kept = (month: number, day: number, fridays = 1954): number[] => {
    const d = dayOf(y, month, day);
    return weekday(d) !== 6 ? [d + (weekday(d) === 0 ? 1 : 0)] : y < fridays ? [] : [d - 1];
  };
  const thanksgiving = thanksgivingOf(y);
  /** Those on which nothing at all trades, futures neither */
  const shut = new Set([
    // On a Saturday it is not made up for: the Friday is the last day of the year.
    ...kept(1, 1, Infinity),
    easter(y) - 2,
    ...kept(12, 25),
  ]);
  const closed = new Set([
    ...shut,
    ...(y >= 1998 ? [nth(y, 1, 1, 3)] : []),
    // The Saturday of Memorial Day in 1970 was not made up for.
    ...(y >= 1971 ? [nth(y, 2, 1, 3), last(y, 5, 1)] : [...kept(2, 22, 1964), ...(y < 1970 ? kept(5, 30, 1964) : [])]),
    ...(y >= 2022 ? kept(6, 19) : []),
    ...kept(7, 4),
    nth(y, 9, 1, 1),
    thanksgiving,
    // Lincoln's Birthday, Columbus Day, Armistice Day, elections
    ...(y < 1954 ? [...kept(2, 12), ...kept(10, 12)] : []),
    ...(y >= 1934 && y < 1954 ? kept(11, 11) : []),
    ...(y < 1969 || (y <= 1980 && y % 4 === 0) ? [nth(y, 11, 1, 1) + 1] : []),
  ]);
  const early = new Set([dayOf(y, 7, 3), thanksgiving + 1, dayOf(y, 12, 24)].filter((d) => weekday(d) > 0 && weekday(d) < 6 && !closed.has(d)));
  cal = { closed, early, shut };
  calendars.set(y, cal);
  return cal;
}

/**
 * When trading ends, in minutes of the day, on short days and on the holidays on which it goes on: until the first there
 * were trades, after the second none. The same table as `usEndings` of the server (market/uscalendar.go), which says where
 * it is from; `testdata/hours.json` of the alerts holds both to it.
 */
const ENDINGS: Record<Exclude<Calendar, 'us'>, { short: [number, number]; holiday: [number, number] }> = {
  vix: { short: [795, 795], holiday: [690, 690] },
  'cme-index': { short: [780, 840], holiday: [780, 780] },
  'cme-goods': { short: [840, 900], holiday: [840, 900] },
};

/** What is left on a day of hours that are usually from–to, in minutes from its midnight; null for nothing. */
function cut(calendar: Calendar | undefined, day: number, from: number, to: number): { from: number; to: number; sure: number } | null {
  const year = calendar && usCalendar(new Date(day * DAY * 1000).getUTCFullYear());
  const holiday = year?.closed.has(day);
  if (!calendar || !year || !(holiday || year.early.has(day))) return { from, to, sure: to };
  if (holiday && (calendar === 'us' || year.shut.has(day))) return null;
  if (calendar === 'us') {
    // Late trading begins and ends three hours earlier too.
    const end = to > 960 ? to - 180 : Math.min(to, 780);
    return { from: from >= 960 ? from - 180 : from, to: end, sure: end };
  }
  const [sure, end] = ENDINGS[calendar][holiday ? 'holiday' : 'short'];
  return from < sure ? { from, to: Math.min(to, end), sure: Math.min(to, sure) } : null;
}

const minutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Trading hours of a market as spans of time. When a bar or the day ends is in market-time.ts. */
export class SessionClock {
  readonly known: boolean;
  private readonly zone: Zone;
  private readonly calendar: Calendar | undefined;
  private readonly cache = new Map<string, Window[]>();

  constructor(private readonly info: Hours | null) {
    this.zone = info?.timezone ?? 'UTC';
    const h = info?.hours;
    this.known = h !== undefined && (h.allDay || h.regular.some(([a, b]) => Boolean(a && b)));
    this.calendar = h?.calendar ?? (info?.kind === 'stock' && this.zone === 'America/New_York' ? 'us' : undefined);
  }

  dayAt = (sec: number): number => Math.floor((sec + zoneOffset(this.zone, sec)) / DAY);

  /** The moment of a time of day (in seconds) there */
  utc(day: number, clock: number): number {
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
    if (h.allDay && kind === 'regular' && h.regular.length === 0) return [{ from: this.utc(day, 0), to: this.utc(day + 1, 0), sure: this.utc(day + 1, 0), day }];
    return h[kind]
      .filter(([a, b]) => a && b)
      .flatMap(([a, b]) => {
        const [from, to] = [minutes(a), minutes(b)];
        // Overnight: the day it is named after is the one it ends on.
        const w = cut(this.calendar, day, to <= from ? from - 1440 : from, to);
        return w ? [{ from: this.utc(day, w.from * 60), to: this.utc(day, w.to * 60), sure: this.utc(day, w.sure * 60), day }] : [];
      })
      .sort((a, b) => a.from - b.from);
  }

  around(sec: number, kind: 'regular' | 'extended'): Window | undefined {
    const day = this.dayAt(sec);
    return [day, day + 1].flatMap((d) => this.on(d, kind)).find((w) => sec >= w.from && sec < w.to);
  }

  /** Whether it is a day whose trading ends early, at a minute that is not known. */
  vague(sec: number): boolean {
    const w = this.around(sec, 'regular') ?? this.around(sec, 'extended');
    return w !== undefined && w.sure < w.to;
  }

  /** The phase to tell the user: 'holiday' once trading may have ended already. */
  state(sec: number): Phase | 'holiday' {
    const w = this.around(sec, 'regular') ?? this.around(sec, 'extended');
    return w && sec >= w.sure ? 'holiday' : this.phase(sec);
  }

  phase(sec: number): Phase {
    if (!this.known || this.around(sec, 'regular')) return 'regular';
    const ext = this.around(sec, 'extended');
    if (!ext) return 'closed';
    const regular = this.on(ext.day, 'regular');
    return regular.length > 0 && sec >= regular[regular.length - 1].to ? 'post' : 'pre';
  }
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
