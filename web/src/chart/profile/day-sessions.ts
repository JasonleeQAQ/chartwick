import { zoneOffset, type Zone } from '../../core/time';

/** One of the owner's sessions, as it is stored. */
export interface DaySession {
  name: string;
  /** Times of day in `zone`; an end at or before the start is on the next day */
  start: string;
  end: string;
  /** IANA name, or 'exchange' */
  zone: string;
  color: string;
  on: boolean;
}

/** Its hours in numbers. */
export interface Hours {
  /** Minutes after midnight */
  start: number;
  end: number;
  zone: Zone;
}

export interface OwnSession extends Hours {
  name: string;
  color: string;
  /** Its place in the stored list */
  index: number;
}

export const MOST_SESSIONS = 5;
const DAY = 1440;

export function readClock(text: unknown, other: number): number {
  const m = /^(\d{1,2}):?(\d{2})$/.exec(String(text ?? '').trim());
  if (!m || Number(m[1]) > 24 || Number(m[2]) > 59 || (Number(m[1]) === 24 && Number(m[2]) > 0)) return other;
  return Number(m[1]) * 60 + Number(m[2]);
}

const zones = new Map<string, boolean>();
export function isZone(zone: string): boolean {
  let ok = zones.get(zone);
  if (ok === undefined) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone });
      ok = true;
    } catch {
      ok = false;
    }
    zones.set(zone, ok);
  }
  return ok;
}

/** What is stored may be anything: only what has hours counts, five at most. */
export function readSessions(raw: unknown): DaySession[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((s): s is DaySession => typeof s === 'object' && s !== null && readClock((s as DaySession).start, -1) >= 0 && readClock((s as DaySession).end, -1) >= 0)
    .slice(0, MOST_SESSIONS)
    .map((s) => ({
      name: String(s.name ?? '').slice(0, 24),
      start: s.start,
      end: s.end,
      zone: typeof s.zone === 'string' && isZone(s.zone) ? s.zone : 'exchange',
      color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#5b7fff',
      on: s.on !== false,
    }));
}

/** The sessions that are switched on. */
export const ownSessions = (raw: unknown, exchange: Zone): OwnSession[] =>
  readSessions(raw).flatMap((s, index) =>
    s.on ? [{ index, name: s.name, color: s.color, start: readClock(s.start, 0), end: readClock(s.end, 0), zone: s.zone === 'exchange' ? exchange : (s.zone as Zone) }] : [],
  );

/** Seconds a session has been open at a time; -1 when it is not. */
export function openFor(sec: number, h: Hours): number {
  const local = sec + zoneOffset(h.zone, sec);
  const clock = local - Math.floor(local / 86_400) * 86_400;
  const [start, end] = [h.start * 60, h.end * 60];
  if (h.start < h.end) return clock >= start && clock < end ? clock - start : -1;
  return clock >= start ? clock - start : clock < end ? clock + 86_400 - start : -1;
}

/** Bars of one opening of one session. */
export interface Run<T> {
  /** Trading day (or longer period) the session opened in */
  key: number;
  /** Which of the sessions */
  part: number;
  opened: number;
  bars: T[];
}

/**
 * Cuts ascending bars into the openings of the sessions. `together`: a bar belongs to one only,
 * the one that opened last, so that no time counts twice; otherwise to every one it lies in.
 */
export function runsOf<T extends { time: number }>(bars: readonly T[], hours: readonly Hours[], keyOf: (sec: number) => number, together: boolean): Array<Run<T>> {
  const out: Array<Run<T>> = [];
  const last: Array<Run<T> | undefined> = hours.map(() => undefined);
  let before = -1;
  for (const b of bars) {
    let latest = -1;
    let since = Infinity;
    const put = (part: number, open: number): void => {
      const opened = b.time - open;
      const run = last[part];
      if (run && run.opened === opened && (!together || before === part)) run.bars.push(b);
      else out.push((last[part] = { key: keyOf(opened), part, opened, bars: [b] }));
      before = part;
    };
    for (let i = 0; i < hours.length; i++) {
      const open = openFor(b.time, hours[i]);
      if (open < 0) continue;
      if (!together) put(i, open);
      else if (open <= since) [latest, since] = [i, open];
    }
    if (together) {
      if (latest >= 0) put(latest, since);
      else before = -1;
    }
  }
  return out;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** Minutes a bar may have at most so that none reaches over the beginning or end of a session. */
export function grain(hours: readonly Hours[], minutes: number, now: number): number {
  return hours.reduce((g, h) => {
    const off = Math.abs(zoneOffset(h.zone, now)) / 60;
    return gcd(gcd(gcd(g, h.start % DAY), h.end % DAY), off % 60);
  }, minutes);
}
