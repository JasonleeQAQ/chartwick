import type { Watchlist, WatchSymbol } from '../../net/types';

export type Item =
  | { kind: 'head'; key: string; height: number; section: number; name: string; count: number; shut: boolean }
  | { kind: 'row'; key: string; height: number; section: number; symbol: string; display: string };
export type RowItem = Extract<Item, { kind: 'row' }>;

export const count = (w: Pick<Watchlist, 'sections'> | undefined): number => w?.sections.reduce((n, s) => n + s.symbols.length, 0) ?? 0;

/** The symbols above the first heading have no heading of their own. */
export const isBare = (w: Pick<Watchlist, 'sections'>, i: number): boolean => i === 0 && w.sections[0]?.name === '';

/** What the panel shows, line by line. */
export function flatten(w: Watchlist | undefined, heights: { row: number; head: number }, label: (x: WatchSymbol) => string): Item[] {
  const out: Item[] = [];
  w?.sections.forEach((s, section) => {
    const bare = isBare(w, section);
    if (!bare) out.push({ kind: 'head', key: `#${section}`, height: heights.head, section, name: s.name, count: s.symbols.length, shut: Boolean(s.collapsed) });
    if (s.collapsed && !bare) return;
    for (const x of s.symbols) out.push({ kind: 'row', key: x.symbol, height: heights.row, section, symbol: x.symbol, display: label(x) });
  });
  return out;
}
