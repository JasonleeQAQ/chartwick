import { formatClock, formatDate, zoneOffset, type Zone } from '../../core/time';
import { parseDateTime } from '../../core/time-input';
import type { AlertQuiet, AlertQuietNow, AlertSpan } from '../../net/types';

export const NEW_YORK = 'America/New_York';
const DAY = 86_400;

/** As `defaultQuiet` in server/internal/alerts/quiet.go: the hours of the US exchanges, switched off. */
export const QUIET: AlertQuiet = { on: false, push: 'silent', loud: [{ days: [1, 2, 3, 4, 5], from: '09:30', to: '16:00', zone: NEW_YORK }] };

/** What there is to set, without what the server says about now. */
export const timesOf = (q: AlertQuiet): AlertQuiet => ({ on: q.on, loud: q.loud, push: q.push, ...(q.holdWebhooks ? { holdWebhooks: true } : {}) });

const dayOf = (sec: number, zone: Zone): string => formatDate(sec, { zone });

/** '21:30' today, 'Thu 09:30' within a week, else with its date. */
export function nearTime(sec: number, now: number, zone: Zone = 'local'): string {
  const clock = formatClock(sec, { zone });
  if (dayOf(sec, zone) === dayOf(now, zone)) return clock;
  const day = formatDate(sec, { zone, weekday: true });
  return `${sec - now < 6 * DAY ? day.split(' ')[0] : day} ${clock}`;
}

/** The time in `zone` when its clocks next show `clock`, on a day that `fits` (0 for Sunday). */
export function nextClock(now: number, clock: string, zone: Zone, fits: (weekday: number) => boolean = () => true): number {
  for (let i = 0; i < 9; i++) {
    // Noon: a day with a change of the clocks is an hour longer or shorter.
    const noon = parseDateTime(`${dayOf(now, zone)}T12:00`, zone) ?? now;
    const day = dayOf(noon + i * DAY, zone);
    const at = parseDateTime(`${day}T${clock}`, zone) ?? 0;
    if (at > now && fits(new Date(`${day}T00:00:00Z`).getUTCDay())) return at;
  }
  return now + DAY;
}

export interface LoudChoice {
  label: string;
  vars: Record<string, string | number>;
  until: number;
}

/** What "loud until…" offers, in the order of time. When it is loud, only what lasts longer. */
export function loudChoices(q: AlertQuietNow, now: number, zone: Zone = 'local'): LoudChoice[] {
  const choice = (label: string, until: number, vars: object = {}): LoudChoice => ({ label, until, vars: { ...vars, time: nearTime(until, now, zone) } });
  const all = [
    choice('alert.quiet.hour', now + 3600),
    choice('alert.quiet.hours', now + 4 * 3600, { n: 4 }),
    choice('alert.quiet.close', nextClock(now, '16:00', NEW_YORK, (d) => d > 0 && d < 6)),
    choice('alert.quiet.morning', nextClock(now, '08:00', zone)),
    ...(q.quiet && q.until ? [choice('alert.quiet.next', q.until)] : []),
  ];
  const seen = new Set<number>();
  return all
    .filter((x) => (q.quiet || !q.until || x.until > q.until) && !seen.has(x.until) && seen.add(x.until))
    .sort((a, b) => a.until - b.until);
}

/** The state in words: the message and the time in it. Null when no quiet times are used. */
export function quietState(q: AlertQuietNow | null, now: number, zone: Zone = 'local'): { label: string; vars: { time: string }; quiet: boolean; excepted: boolean } | null {
  if (!q?.on) return null;
  const vars = { time: q.until ? nearTime(q.until, now, zone) : '' };
  const excepted = (q.loudUntil ?? 0) > now;
  if (q.quiet) return { label: q.until ? 'alert.quiet.now' : 'alert.quiet.always', vars, quiet: true, excepted: false };
  return { label: excepted ? 'alert.quiet.excepted' : q.until ? 'alert.quiet.nextQuiet' : 'alert.quiet.tip.loud', vars, quiet: false, excepted };
}

/** A span by the clocks of another zone as they are now, and how many days its begin moves. */
export function spanIn(s: AlertSpan, now: number, zone: Zone = 'local'): { from: string; to: string; days: number } {
  const shift = zoneOffset(zone, now) - zoneOffset(s.zone, now);
  const move = (clock: string): { clock: string; days: number } => {
    const [h, m] = clock.split(':').map(Number);
    const at = h * 60 + m + shift / 60;
    const within = ((at % 1440) + 1440) % 1440;
    return { clock: `${String(Math.floor(within / 60)).padStart(2, '0')}:${String(within % 60).padStart(2, '0')}`, days: Math.floor(at / 1440) };
  };
  const from = move(s.from);
  return { from: from.clock, to: move(s.to).clock, days: from.days };
}

/** The IANA name of this device's zone: "local" would mean the server's there. */
export const deviceZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
