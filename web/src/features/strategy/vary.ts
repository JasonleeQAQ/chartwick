import type { InputSpec } from '../../net/types';
import type { StrategyVary } from './types';

export const MOST_RUNS = 1000;
export const MOST_VARIED = 4;

/** What the user wants tried of one input. */
export interface VaryRow {
  spec: InputSpec;
  on: boolean;
  from: number;
  to: number;
  step: number;
}

/** Inputs with a range or a few choices; colours and free texts have nothing to try step by step. */
export const canVary = (s: InputSpec): boolean => s.kind === 'int' || s.kind === 'float' || s.kind === 'bool' || (s.options?.length ?? 0) > 1;
const listed = (s: InputSpec): unknown[] | null => (s.kind === 'bool' ? [true, false] : s.options?.length ? s.options : s.numOptions?.length ? s.numOptions : null);
export const isRange = (s: InputSpec): boolean => listed(s) === null;

/** A first range around the present value: half to one and a half times, in about ten steps. */
export function firstRow(spec: InputSpec, value: unknown): VaryRow {
  const v = Number(value);
  const now = Number.isFinite(v) ? v : 0;
  const int = spec.kind === 'int';
  const tidy = (x: number): number => (int ? Math.round(x) : Number(x.toPrecision(3)));
  const lo = tidy(now === 0 ? 0 : Math.min(now * 0.5, now * 1.5));
  const hi = tidy(now === 0 ? 10 : Math.max(now * 0.5, now * 1.5));
  const from = Math.max(spec.min ?? -Infinity, lo);
  const to = Math.min(spec.max ?? Infinity, Math.max(hi, from + (int ? 1 : 0)));
  const step = spec.step ?? (int ? Math.max(1, Math.round((to - from) / 10)) : Number(((to - from) / 10 || 1).toPrecision(1)));
  return { spec, on: false, from, to, step };
}

/** How many values a row stands for; 0 when it makes no sense. */
export function valuesOf(r: VaryRow): number {
  const l = listed(r.spec);
  if (l) return l.length;
  if (![r.from, r.to, r.step].every(Number.isFinite) || r.step <= 0 || r.to < r.from) return 0;
  return Math.floor((r.to - r.from) / r.step + 1e-9) + 1;
}

/** Runs of all the rows that are on: 0 when none is, or one of them is wrong. */
export function runsOf(rows: readonly VaryRow[]): number {
  const on = rows.filter((r) => r.on);
  return on.length === 0 ? 0 : on.reduce((n, r) => n * valuesOf(r), 1);
}

export const varyOf = (rows: readonly VaryRow[]): StrategyVary[] =>
  rows
    .filter((r) => r.on)
    .map((r) => {
      const l = listed(r.spec);
      return l ? { input: r.spec.id, values: l } : { input: r.spec.id, from: r.from, to: r.to, step: r.step };
    });
