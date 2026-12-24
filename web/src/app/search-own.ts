import type { SearchLimits, SearchResult } from '../net/types';

export type Found = Pick<SearchResult, 'symbol' | 'code'> & Partial<SearchResult> & { source?: string; label?: string };

/** What was typed is this code: there is nothing to wait for. */
export const isCode = (r: Found, q: string): boolean => [r.code, r.symbol, r.label].some((x) => x?.toUpperCase() === q.toUpperCase());

/** How well a symbol fits: its code, the beginning of it, of a word of its name; null is not at all. */
function rank(r: Found, q: string): number | null {
  const low = q.toLowerCase();
  if (isCode(r, q)) return 0;
  if (r.code.toLowerCase().startsWith(low) || r.label?.toLowerCase().startsWith(low)) return 1;
  // One letter begins a word of nearly every name.
  if (low.length < 2 && !/\p{Script=Han}/u.test(low)) return null;
  const names = [r.name, r.nameZh].map((n) => n?.toLowerCase() ?? '');
  if (names.some((n) => n.startsWith(low))) return 2;
  const inside = /\p{Script=Han}/u.test(low) ? [low] : [' ', '(', '.', '/', '&', '-'].map((c) => c + low);
  return names.some((n) => inside.some((x) => n.includes(x))) ? 3 : null;
}

/** Those of the symbols at hand that fit, the nearest first: shown at once, before the server has answered. */
export function ownHits(q: string, known: readonly Found[], { kind, exchange, source }: SearchLimits = {}): Found[] {
  const seen = new Set<string>();
  return known
    .flatMap((r) => {
      const n = rank(r, q);
      const out = n === null || seen.has(r.symbol) || (kind && r.kind !== kind) || (exchange && r.exchange !== exchange) || (source && r.source !== source);
      if (out) return [];
      seen.add(r.symbol);
      return [{ r, n }];
    })
    .sort((a, b) => a.n - b.n)
    .map(({ r }) => r);
}

/** The answer of the server with those first that are shown already. Only what is exactly the code that was typed comes before them. */
export function withOwn(q: string, own: readonly Found[], found: readonly Found[]): Found[] {
  const bySymbol = new Map(found.map((r) => [r.symbol, r]));
  const mine = own.map((r) => ({ ...r, ...bySymbol.get(r.symbol) }));
  const there = new Set(own.map((r) => r.symbol));
  const others = found.filter((r) => !there.has(r.symbol));
  const first = mine.some((r) => isCode(r, q)) ? [] : others.filter((r) => isCode(r, q));
  return [...first, ...mine, ...others.filter((r) => !first.includes(r))];
}
