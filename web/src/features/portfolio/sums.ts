import type { Row } from './live';

/** What some holdings come to. A part is that of the whole sum, not a mean of the parts; null is that nothing of it is known. */
export interface Sum {
  /** Holdings, and those among them without a price, which are not in the sums */
  n: number;
  without: number;
  value: number | null;
  share: number | null;
  day: number | null;
  dayPart: number | null;
  open: number | null;
  openPart: number | null;
  realised: number;
  income: number;
  total: number | null;
  totalPart: number | null;
}

const isOpen = (x: Row): boolean => Number(x.h.qty) > 0;

export function sumOf(rows: readonly Row[]): Sum {
  const add = (of: (x: Row) => number | null, list = rows): number | null => {
    const known = list.map(of).filter((v): v is number => v !== null);
    return known.length > 0 ? known.reduce((a, b) => a + b, 0) : null;
  };
  const part = (a: number | null, b: number | null): number | null => (a === null || b === null || !(b > 0) ? null : a / b);
  const held = rows.filter(isOpen);
  const [day, open, total] = [add((x) => x.day), add((x) => x.open), add((x) => x.total)];
  return {
    n: rows.length,
    without: held.filter((x) => x.value === null).length,
    value: add((x) => x.value, held),
    share: add((x) => x.share, held),
    day,
    dayPart: part(day, add((x) => (x.day === null ? null : x.dayBase))),
    open,
    openPart: part(open, add((x) => (x.open === null ? null : x.h.cost))),
    realised: add((x) => x.realised) ?? 0,
    income: add((x) => x.income) ?? 0,
    total,
    totalPart: part(total, add((x) => (x.total === null ? null : x.h.in))),
  };
}

/** Figures of companies that a portfolio has as a whole, each company by what is held of it */
const WHOLE: Record<string, 'mean' | 'harmonic'> = { yield: 'mean', beta1: 'mean', beta3: 'mean', beta5: 'mean', pe: 'harmonic' };

/**
 * Of what is owned: the mean by value, and for a price to earnings the value over the earnings that come with it, which
 * is what one pays for a dollar of them. Null for figures that mean nothing for several companies together.
 */
export function wholeOf(col: string, rows: readonly Row[], of: (x: Row) => unknown): { v: number; n: number; all: number } | null {
  const way = WHOLE[col];
  const owned = rows.filter((x) => isOpen(x) && !x.h.short && x.value !== null && x.value > 0);
  const known = owned.map((x) => ({ w: x.value as number, v: of(x) })).filter((x): x is { w: number; v: number } => typeof x.v === 'number' && Number.isFinite(x.v) && (way !== 'harmonic' || x.v > 0));
  if (!way || known.length === 0) return null;
  const weight = known.reduce((n, x) => n + x.w, 0);
  const v = way === 'mean' ? known.reduce((n, x) => n + x.w * x.v, 0) / weight : weight / known.reduce((n, x) => n + x.w / x.v, 0);
  return { v, n: known.length, all: owned.length };
}
