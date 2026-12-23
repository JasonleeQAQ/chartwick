import { zoneOffset, type Zone } from '../../core/time';
import type { SymbolInfo } from '../../net/types';

/** How a market counts its trading days. */
export interface Calendar {
  zone: Zone;
  /** Seconds before midnight at which the next trading day begins (futures: 18:00 New York = 6 h) */
  early: number;
}

export type Period = 'day' | 'week' | 'month' | 'quarter' | 'year';

const DAY = 86_400;

export function calendarOf(info: Pick<SymbolInfo, 'kind' | 'timezone'> | null, fallback: Zone = 'UTC'): Calendar {
  const zone = info?.timezone || fallback;
  if (info?.kind !== 'future') return { zone, early: 0 };
  const early = zone === 'America/Chicago' ? 7 : zone.startsWith('America/') ? 6 : zone.startsWith('Asia/') ? 3 : 0;
  return { zone, early: early * 3600 };
}

/** Days since 1970 of the trading day a time belongs to; weekend evenings count for Monday. */
export function tradingDay(sec: number, cal: Calendar): number {
  const day = Math.floor((sec + zoneOffset(cal.zone, sec) + cal.early) / DAY);
  if (cal.early === 0) return day;
  const weekday = (day + 4) % 7;
  return weekday === 6 ? day + 2 : weekday === 0 ? day + 1 : day;
}

/** Same number for all times of one period; larger for later periods. `every` joins several into one. */
export function sessionKey(sec: number, cal: Calendar, period: Period, every = 1): number {
  const day = tradingDay(sec, cal);
  const n = Math.max(1, Math.round(every));
  if (period === 'day') return Math.floor(day / n);
  // Weeks begin on Mondays; 1970-01-01 was a Thursday.
  if (period === 'week') return Math.floor((day + 3) / 7 / n);
  const d = new Date(day * DAY * 1000);
  const month = d.getUTCFullYear() * 12 + d.getUTCMonth();
  return Math.floor(month / (period === 'month' ? 1 : period === 'quarter' ? 3 : 12) / n);
}
