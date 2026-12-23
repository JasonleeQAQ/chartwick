import { addDays } from '../calendar/week';

/** Reply of /api/yields */
export interface CurvesReply {
  state: 'ok' | 'unavailable';
  next?: number;
  asOf: number;
  latest?: string;
  terms: string[];
  curves: Curve[];
}
export interface Curve {
  asked: string;
  date: string;
  values: Array<number | null>;
}
/** Reply of /api/yields/spread */
export interface SpreadReply {
  state: 'ok' | 'unavailable';
  next?: number;
  asOf: number;
  of: [string, string];
  dates: string[];
  a: number[];
  b: number[];
  missing?: number;
}

export const PAIRS = [['10Y', '2Y'], ['10Y', '3M'], ['30Y', '5Y']] as const;
export const RANGES = [1, 5, 10, 0] as const;

/** The same day of an earlier month; the last one of a shorter month */
export function monthsBefore(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 - n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return addDays(first.toISOString().slice(0, 10), Math.min(d, last) - 1);
}

/** Difference in percentage points, without what computing with fractions adds */
export const less = (a: number | null | undefined, b: number | null | undefined): number | null => (a === null || a === undefined || b === null || b === undefined ? null : Math.round((a - b) * 100) / 100);

/** Stretches below zero as positions from and to */
export function below(values: readonly number[]): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  values.forEach((v, i) => {
    if (v >= 0) return;
    const last = out.at(-1);
    if (last && last.to === i - 1) last.to = i;
    else out.push({ from: i, to: i });
  });
  return out;
}

export const signed = (v: number | null): string => (v === null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`);
