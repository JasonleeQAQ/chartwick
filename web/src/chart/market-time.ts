import { t } from '../core/i18n';
import { readInterval } from '../core/time';
import type { Session } from '../net/types';
import './later-messages';
import { DAY, weekday, type SessionClock, type Window } from './sessions';

/** When trading that is going on at `sec` stops, breaks between adjoining spans not counted. */
function stopOf(clock: SessionClock, sec: number, session: Session): Window | null {
  const kinds = session === 'eth' ? (['extended', 'regular'] as const) : (['regular'] as const);
  let end: Window | null = null;
  for (let at = sec, n = 0; n < 6; n++) {
    const w = kinds.map((k) => clock.around(at, k)).filter((x) => x !== undefined).sort((a, b) => b.to - a.to)[0];
    if (!w) break;
    end = w;
    at = w.to;
  }
  return end;
}

/** When the bar that opened at `start` is finished; null when trading was not going on then, or when it is not known. */
export function barEnd(clock: SessionClock, start: number, tf: string, session: Session = 'rth'): number | null {
  const iv = readInterval(tf);
  if (!iv) return null;
  const unit = { s: 1, m: 60, h: 3600 }[iv.unit as string];
  if (unit) {
    const end = start + iv.n * unit;
    if (!clock.known) return end;
    const stop = stopOf(clock, start, session);
    return stop === null || (stop.sure < stop.to && end > stop.sure) ? null : Math.min(end, stop.to);
  }
  // Days and longer end with the last regular close of their span.
  if (!clock.known) return iv.unit === 'D' ? start + iv.n * DAY : null;
  const first = clock.dayAt(start);
  // An overnight session opens on the evening before the day it belongs to.
  const day = clock.on(first, 'regular').length === 0 && clock.on(first + 1, 'regular').length > 0 ? first + 1 : first;
  let to = day;
  if (iv.unit === 'D') {
    // Bars of several days count trading days.
    for (let n = 1, guard = 0; n < iv.n && guard < iv.n * 3 + 10; guard++) if (clock.on(++to, 'regular').length > 0) n++;
  } else if (iv.unit === 'W') to = day - ((weekday(day) + 6) % 7) + 7 * iv.n - 1;
  else {
    const d = new Date(day * DAY * 1000);
    to = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + iv.n, 0) / 1000 / DAY;
  }
  for (let d = to; d >= day; d--) {
    const w = clock.on(d, 'regular').at(-1);
    if (w) return w.sure < w.to ? null : w.to;
  }
  return null;
}

/** The next regular opening after `sec`. */
export function nextOpen(clock: SessionClock, sec: number): number | null {
  for (let d = clock.dayAt(sec), n = 0; n < 12; n++, d++) {
    const w = clock.on(d, 'regular').find((x) => x.from > sec);
    if (w) return w.from;
  }
  return null;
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

/** "Market open, closes in 1:04:59"; "Market open, holiday hours, closes early" where the minute is not known */
export function marketText(clock: SessionClock, between = ', '): string {
  const now = Date.now() / 1000;
  const phase = clock.state(now);
  if (phase === 'holiday') return t('market.holiday') + between + t('market.maybe');
  if (phase === 'regular' && clock.vague(now)) return t('market.regular') + between + t('market.early');
  const open = phase === 'regular';
  const time = countdownText(open ? barEnd(clock, now, '1D') : nextOpen(clock, now), now);
  return t(`market.${phase}`) + (time ? between + t(open ? 'market.closes' : 'market.opens', { time }) : '');
}
