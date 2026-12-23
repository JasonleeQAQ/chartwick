import type { Figures } from './model';
import type { EconomyView } from './state';

export interface Line {
  code: string;
  slot: number;
  /** As published, one for each period that is shown */
  own: Array<number | null>;
  /** What is drawn */
  y: Array<number | null>;
}
export interface Lines {
  /** The first period that is shown */
  from: number;
  n: number;
  lines: Line[];
  /** Countries without anything to draw */
  missing: string[];
}

const PER_YEAR = { year: 1, quarter: 4, month: 12 } as const;

/** The chosen countries over the last years, up to the newest period one of them has */
export function linesOf(f: Figures, v: Pick<EconomyView, 'picks' | 'years' | 'scale'>): Lines {
  let end = -1;
  let begin = f.n;
  for (const { id } of v.picks) {
    const s = f.of.areas[id];
    if (!s) continue;
    begin = Math.min(begin, s.at);
    end = Math.max(end, s.at + s.v.length - 1);
  }
  if (end < 0) return { from: 0, n: 0, lines: [], missing: v.picks.map((p) => p.id) };
  const from = v.years === 0 ? begin : Math.max(begin, end - v.years * PER_YEAR[f.of.step]);
  const n = end - from + 1;
  const missing: string[] = [];
  const lines = v.picks.flatMap(({ id, slot }): Line[] => {
    const own = Array.from({ length: n }, (_, i) => f.value(id, from + i));
    const base = own.find((x) => x !== null) ?? null;
    // Something that starts at zero or below cannot be measured against its start.
    const usable = v.scale === 'normal' ? base !== null : base !== null && base > 0;
    if (!usable) {
      missing.push(id);
      return [];
    }
    return [{ code: id, slot, own, y: v.scale === 'normal' ? own : own.map((x) => (x === null ? null : (x / (base as number)) * 100)) }];
  });
  return { from, n, lines, missing };
}

/** A value between two gaps would not be seen without a dot. */
export const isLonely = (y: ReadonlyArray<number | null>): boolean => y.some((v, i) => v !== null && (y[i - 1] ?? null) === null && (y[i + 1] ?? null) === null);

/** The last periods of a country up to one, for the small history */
export function historyOf(f: Figures, code: string, i: number): number[] {
  const n = f.of.step === 'year' ? 21 : f.of.step === 'quarter' ? 21 : 37;
  const out: number[] = [];
  for (let k = Math.max(0, i - n + 1); k <= i; k++) {
    const v = f.value(code, k);
    if (v !== null) out.push(v);
  }
  return out;
}
