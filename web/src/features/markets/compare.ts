import { isParam, PARAM_FAMILIES, type ParamFamily } from './params';

/** How a column is compared, besides lying between two numbers; the words are those of the server. */
export const OPS = ['gt', 'lt', 'ge', 'le', 'eq', 'out', 'up', 'down'] as const;
export type Op = (typeof OPS)[number];
export const isCross = (op: string | undefined): boolean => op === 'up' || op === 'down';

export interface Comparison {
  op: Op;
  /** A number as it was written, a column of the same unit, or two numbers with a comma for `out` */
  right: string;
  /** A cross within so many daily bars */
  bars?: number;
}
export const MOST_BARS = 10;

/** Columns that can be compared with each other */
const UNITS: ReadonlyArray<{ ids: readonly string[]; families: readonly ParamFamily[] }> = [
  { ids: ['price', 'open', 'high', 'low', 'yearHigh', 'yearLow', 'extPrice'], families: ['sma', 'ema'] },
  { ids: ['rsi', 'stoch'], families: ['rsi'] },
  { ids: ['macd', 'macdSignal'], families: [] },
  { ids: ['volume', 'avgVolume', 'extVolume'], families: [] },
  { ids: ['pct', 'extPct', 'gap', 'range', 'perfW', 'perfM', 'perf3M', 'perf6M', 'perfYtd', 'perfY'], families: [] },
];
const CROSSING = ['price', 'rsi', 'macd', 'macdSignal'];

const familyIn = (id: string): ParamFamily | undefined => (isParam(id) ? PARAM_FAMILIES.find((f) => id.startsWith(`${f}.`)) : undefined);
const unitOf = (id: string): (typeof UNITS)[number] | undefined => UNITS.find((u) => u.ids.includes(id) || u.families.some((f) => f === familyIn(id)));
export const canCross = (id: string): boolean => CROSSING.includes(id) || isParam(id);

/** What may stand on the right side: columns, and families whose length is still to be chosen */
export function rightSides(col: string, cross: boolean): { ids: string[]; families: readonly ParamFamily[] } {
  const u = unitOf(col);
  return u ? { ids: u.ids.filter((id) => id !== col && (!cross || canCross(id))), families: u.families } : { ids: [], families: [] };
}
export const fitsRight = (col: string, right: string, cross: boolean): boolean => {
  const { ids, families } = rightSides(col, cross);
  return right !== col && (ids.includes(right) || families.some((f) => f === familyIn(right)));
};

export const isNumberText = (s: string): boolean => /^-?\d{1,15}(\.\d{1,8})?$/.test(s);

/** A comparison out of what is stored or typed, null when the server would refuse it. Only stocks have the columns of daily bars. */
export function readComparison(col: string, raw: { op?: unknown; right?: unknown; bars?: unknown }, stocks: boolean): Comparison | null {
  const op = OPS.find((x) => x === raw.op);
  const { right } = raw;
  if (!op || typeof right !== 'string') return null;
  if (op === 'out') {
    const [a, b, more] = right.split(',');
    return more === undefined && b !== undefined && isNumberText(a) && isNumberText(b) && Number(a) < Number(b) ? { op, right } : null;
  }
  const cross = isCross(op);
  if (cross && !(stocks && canCross(col))) return null;
  if (!isNumberText(right) && !(stocks && fitsRight(col, right, cross))) return null;
  if (!cross) return { op, right };
  const bars = typeof raw.bars === 'number' && Number.isInteger(raw.bars) ? Math.min(MOST_BARS, Math.max(1, raw.bars)) : 1;
  return { op, right, bars };
}
export const comparisonQuery = (col: string, c: Comparison): string => `${col}:${c.op}:${c.right}${isCross(c.op) && c.bars && c.bars > 1 ? `:${c.bars}` : ''}`;
