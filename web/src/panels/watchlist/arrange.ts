import type { Watchlist, WatchSymbol } from '../../net/types';
import { flatten, type Item } from './model';

export const GROUPS = ['section', 'none', 'currency', 'kind', 'industry', 'exchange'] as const;
export type Group = (typeof GROUPS)[number];

interface Arrangement {
  group: Group;
  /** What a symbol goes under, for groups other than the user's sections; "" is not known */
  groupOf(symbol: string): string;
  /** Closed groups */
  closed: ReadonlySet<string>;
  /** What rows are put in order by; null leaves them in the order of the list */
  value: ((x: WatchSymbol) => number | string | undefined) | null;
  desc: boolean;
  label(x: WatchSymbol): string;
}

/** Those without a value come last, whichever way. */
export function inOrder<T>(list: readonly T[], value: (x: T) => number | string | undefined, desc: boolean): T[] {
  return list
    .map((x) => ({ x, v: value(x) }))
    .sort(({ v: p }, { v: q }) => {
      if (p === undefined || q === undefined) return Number(p === undefined) - Number(q === undefined);
      return (p < q ? -1 : p > q ? 1 : 0) * (desc ? -1 : 1);
    })
    .map(({ x }) => x);
}

/** The lines of a list in the order and the groups of the display. The list itself stays as it is. */
export function arrange(w: Watchlist | undefined, heights: { row: number; head: number }, o: Arrangement): Item[] {
  const { value } = o;
  const sort = (l: WatchSymbol[]): WatchSymbol[] => (value ? inOrder(l, value, o.desc) : l);
  if (!w || o.group === 'section') return flatten(w && { ...w, sections: w.sections.map((s) => ({ ...s, symbols: sort(s.symbols) })) }, heights, o.label);
  const sectionOf = new Map(w.sections.flatMap((s, i) => s.symbols.map((x) => [x.symbol, i] as const)));
  const rows = (l: WatchSymbol[]): Item[] =>
    sort(l).map((x) => ({ kind: 'row', key: x.symbol, height: heights.row, section: sectionOf.get(x.symbol) ?? 0, symbol: x.symbol, display: o.label(x) }));
  const all = w.sections.flatMap((s) => s.symbols);
  if (o.group === 'none') return rows(all);
  const groups = new Map<string, WatchSymbol[]>();
  for (const x of all) groups.set(o.groupOf(x.symbol), [...(groups.get(o.groupOf(x.symbol)) ?? []), x]);
  return Array.from(groups)
    .sort(([a], [b]) => Number(a === '') - Number(b === '') || a.localeCompare(b))
    .flatMap(([name, l]) => {
      const key = `@${name}`;
      const shut = o.closed.has(key);
      return [{ kind: 'head', key, height: heights.head, section: -1, name, count: l.length, shut } as Item, ...(shut ? [] : rows(l))];
    });
}
