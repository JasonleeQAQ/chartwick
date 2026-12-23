import { wallClock } from '../../core/time';
import type { Calendar } from './sessions';

/** Minutes after midnight in the exchange's zone. */
export function minuteOfDay(sec: number, cal: Calendar): number {
  const d = wallClock(sec, cal.zone);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export interface Span<T> {
  key: number;
  from: number;
  /** Index after the last one */
  to: number;
  bars: readonly T[];
}

/** Cuts ascending bars into runs with the same key. */
export function splitBy<T extends { time: number }>(bars: readonly T[], key: (sec: number) => number): Array<Span<T>> {
  const out: Array<Span<T>> = [];
  let from = 0;
  let now = NaN;
  for (let i = 0; i <= bars.length; i++) {
    const k = i < bars.length ? key(bars[i].time) : NaN;
    if (i > 0 && k === now) continue;
    if (i > from) out.push({ key: now, from, to: i, bars: bars.slice(from, i) });
    from = i;
    now = k;
  }
  return out;
}
