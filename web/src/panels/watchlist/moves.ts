import type { Watchlist, WatchSection } from '../../net/types';
import { isBare, type Item } from './model';

/** What the server accepts (server/internal/state). */
export const LIMITS = { lists: 50, sections: 100, symbols: 1000, total: 10_000 };

/** A place between symbols: before one of them, or at the end of the section. */
export interface Place {
  section: number;
  before: string | null;
}

export const newSection = (name = ''): WatchSection => ({ name, symbols: [] });

/** An empty part without a heading is nothing the user could see. */
function tidy(w: Watchlist): void {
  if (isBare(w, 0) && w.sections.length > 1 && w.sections[0].symbols.length === 0) w.sections.shift();
}

export function dropSymbols(w: Watchlist, symbols: Iterable<string>): void {
  const gone = new Set(symbols);
  for (const s of w.sections) s.symbols = s.symbols.filter((x) => !gone.has(x.symbol));
  tidy(w);
}

/** Puts symbols, in the order they have in the list, to one place. */
export function moveSymbols(w: Watchlist, symbols: Iterable<string>, to: Place): void {
  const set = new Set(symbols);
  const dst = w.sections[to.section];
  if (!dst) return;
  let { before } = to;
  if (before !== null && set.has(before)) {
    const at = dst.symbols.findIndex((x) => x.symbol === before);
    before = dst.symbols.slice(Math.max(at, 0)).find((x) => !set.has(x.symbol))?.symbol ?? null;
  }
  const items = w.sections.flatMap((s) => s.symbols.filter((x) => set.has(x.symbol)));
  for (const s of w.sections) s.symbols = s.symbols.filter((x) => !set.has(x.symbol));
  const at = before === null ? -1 : dst.symbols.findIndex((x) => x.symbol === before);
  dst.symbols.splice(at < 0 ? dst.symbols.length : at, 0, ...items);
  tidy(w);
}

/** Puts section `from` before the one that is at `to` now; `to` may be one behind the last. */
export function moveSection(w: Watchlist, from: number, to: number): void {
  if (!w.sections[from] || isBare(w, from)) return;
  const at = Math.max(to, isBare(w, 0) ? 1 : 0);
  const [s] = w.sections.splice(from, 1);
  w.sections.splice(at > from ? at - 1 : at, 0, s);
}

/** Takes a heading away. Its symbols join the section above; under the first heading they stay without one. */
export function dropSection(w: Watchlist, i: number): void {
  const s = w.sections[i];
  if (!s) return;
  if (i === 0) {
    s.name = '';
    delete s.collapsed;
  } else {
    w.sections[i - 1].symbols.push(...s.symbols);
    w.sections.splice(i, 1);
  }
  tidy(w);
}

/** Where a drop at height `y` goes: the line it is shown at, and the section it goes into when that is closed. */
export function placeAt(items: readonly Item[], tops: readonly number[], y: number): { line: number; place: Place; into?: number } | null {
  if (items.length === 0) return null;
  let i = 0;
  while (i < items.length - 1 && tops[i + 1] <= y) i++;
  const it = items[i];
  const low = y - tops[i] > it.height / 2;
  if (it.kind === 'row') {
    if (!low) return { line: i, place: { section: it.section, before: it.symbol } };
    const next = items[i + 1];
    return { line: i + 1, place: { section: it.section, before: next?.kind === 'row' ? next.symbol : null } };
  }
  const above = items[i - 1];
  // The upper edge of a heading is the end of what is above it, if that is open.
  if (above?.kind === 'row' && y - tops[i] < it.height / 3) return { line: i, place: { section: above.section, before: null } };
  if (it.shut) return { line: i + 1, place: { section: it.section, before: null }, into: it.section };
  const next = items[i + 1];
  return { line: i + 1, place: { section: it.section, before: next?.kind === 'row' ? next.symbol : null } };
}

/** Before which section one dropped at height `y` goes, and the line it is shown at. */
export function sectionAt(items: readonly Item[], tops: readonly number[], y: number): { line: number; to: number } | null {
  const heads = items.flatMap((it, i) => (it.kind === 'head' ? [{ i, section: it.section }] : []));
  if (heads.length === 0) return null;
  for (const [n, head] of heads.entries()) {
    const end = tops[heads[n + 1]?.i ?? items.length];
    if (y < (tops[head.i] + end) / 2) return { line: head.i, to: head.section };
  }
  return { line: items.length, to: heads[heads.length - 1].section + 1 };
}
