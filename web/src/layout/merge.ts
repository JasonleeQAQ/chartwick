import type { ChartCellState } from '../chart/state';
import { deepEqual } from '../core/equal';
import { mergeValue } from '../core/merge-value';
import type { LayoutDoc } from './model';

/** Parts of a chart that fit together, or not at all */
const WHOLE = ['scale', 'scaleBefore', 'secondScales', 'panes'] as const;

const picked = <T extends object, K extends keyof T>(from: T, keys: readonly K[]): Pick<T, K> =>
  Object.fromEntries(keys.filter((k) => from[k] !== undefined).map((k) => [k, from[k]])) as Pick<T, K>;

/** The fields as the side has them that changed them; both: as here. */
const chosen = <T extends object, K extends keyof T>(keys: readonly K[], base: T | undefined, mine: T, theirs: T): Pick<T, K> =>
  picked(base && deepEqual(picked(base, keys), picked(mine, keys)) ? theirs : mine, keys);

const without = <T extends object, K extends keyof T>(from: T, keys: readonly K[]): Omit<T, K> => {
  const out = { ...from };
  for (const k of keys) delete out[k];
  return out;
};

/**
 * Two devices have changed the same layout: what was done here since `base` is done again on theirs, chart by chart and
 * indicator by indicator. Where each has scrolled to, and which chart is the active one, is its own.
 */
export function mergeLayout(base: LayoutDoc, mine: LayoutDoc, theirs: LayoutDoc): LayoutDoc {
  const chart = (l: LayoutDoc, id: string): ChartCellState | undefined => l.charts.find((c) => c.id === id);
  const all = mergeValue(base, mine, theirs) as LayoutDoc;
  const charts = all.charts.map((c) => {
    const [was, here, there] = [chart(base, c.id), chart(mine, c.id), chart(theirs, c.id)];
    if (!here || !there) return c;
    return { ...without(c, [...WHOLE, 'range', 'barSpacing']), ...chosen(WHOLE, was, here, there), ...picked(here, ['range', 'barSpacing']) } as ChartCellState;
  });
  return { ...(without(all, ['grid', 'sizes']) as LayoutDoc), ...chosen(['grid', 'sizes'], base, mine, theirs), active: mine.active, charts };
}

/** What an earlier page could not send: only what it had done to the layout, not where it had scrolled to. */
export function recoverLayout(server: unknown, mine: unknown, base: unknown, newer: boolean): LayoutDoc {
  const theirs = server as LayoutDoc;
  const [was, kept] = [base ?? server, mine] as LayoutDoc[];
  const out = newer ? mergeLayout(was, theirs, kept) : mergeLayout(was, kept, theirs);
  const charts = out.charts.map((c) => {
    const there = theirs.charts.find((x) => x.id === c.id);
    return there ? ({ ...without(c, ['range', 'barSpacing']), ...picked(there, ['range', 'barSpacing']) } as ChartCellState) : c;
  });
  return { ...out, active: theirs.active, charts };
}
