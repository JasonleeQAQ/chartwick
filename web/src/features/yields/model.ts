import { addDays } from '../calendar/week';
import type { MarketCode } from './countries';

/** Reply of /api/yields */
export interface CurvesReply {
  state: 'ok' | 'unavailable';
  next?: number;
  asOf: number;
  /** Something is being read: ask again soon */
  more?: boolean;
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

/** Of a country in /api/yields/countries */
export interface Market {
  code: MarketCode;
  terms: string[];
  /** The first year that is shown */
  first: number;
  link: string;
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
export function below(values: ReadonlyArray<number | null>): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  values.forEach((v, i) => {
    if (v === null || v >= 0) return;
    const last = out.at(-1);
    if (last && last.to === i - 1) last.to = i;
    else out.push({ from: i, to: i });
  });
  return out;
}

export const signed = (v: number | null): string => (v === null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`);

const months = (term: string): number => Number.parseFloat(term) * (term.endsWith('Y') ? 12 : 1);
/** The terms of two countries together, the shortest first */
export const termsOf = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])].sort((x, y) => months(x) - months(y));
/** The values of a curve at the terms of the picture, null for a term the country does not have */
export const onTerms = (all: readonly string[], own: readonly string[], values: ReadonlyArray<number | null>): Array<number | null> => all.map((x) => values[own.indexOf(x)] ?? null);

export interface Rows {
  dates: string[];
  /** The long and the short yield of the first and of the second country */
  a: Array<number | null>;
  b: Array<number | null>;
  c: Array<number | null>;
  d: Array<number | null>;
}
/** Both countries on every day one of them has. Their holidays differ: a day without a value stays empty. */
export function together(x: Pick<SpreadReply, 'dates' | 'a' | 'b'>, y: Pick<SpreadReply, 'dates' | 'a' | 'b'> | null): Rows {
  const out: Rows = { dates: [], a: [], b: [], c: [], d: [] };
  const other = y ?? { dates: [], a: [], b: [] };
  for (let i = 0, k = 0; i < x.dates.length || k < other.dates.length; ) {
    const [p, q] = [x.dates[i] ?? '9999', other.dates[k] ?? '9999'];
    out.dates.push(p < q ? p : q);
    out.a.push(p <= q ? x.a[i] : null);
    out.b.push(p <= q ? x.b[i] : null);
    out.c.push(q <= p ? other.a[k] : null);
    out.d.push(q <= p ? other.b[k] : null);
    if (p <= q) i++;
    if (q <= p) k++;
  }
  return out;
}
