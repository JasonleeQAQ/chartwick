import type { AppState, Watchlist, WatchSection, WatchSymbol } from '../net/types';
import { deepEqual } from './equal';

/**
 * Three-way merge of the user's state. What was done here since `base` is found out as single steps (added,
 * removed, moved, renamed) and done again on `theirs`, so that two devices can change the same list.
 * Doing it on a state that has these steps already changes nothing.
 */

/** Positions of a longest increasing run: what has kept its order. Everything else was moved. */
function stayed(order: readonly number[]): Set<number> {
  const ends: number[] = [];
  const before: number[] = [];
  order.forEach((v, i) => {
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (order[ends[mid]] < v) lo = mid + 1;
      else hi = mid;
    }
    before[i] = lo > 0 ? ends[lo - 1] : -1;
    ends[lo] = i;
  });
  const out = new Set<number>();
  for (let i = ends.at(-1) ?? -1; i >= 0; i = before[i]) out.add(i);
  return out;
}

/** The ids of `mine` that were there before and have another place among the others now. */
function movedIn(base: readonly string[], mine: readonly string[]): Set<string> {
  const at = new Map(base.map((id, i) => [id, i]));
  const both = mine.filter((id) => at.has(id));
  const keep = stayed(both.map((id) => at.get(id) as number));
  return new Set(both.filter((_, i) => !keep.has(i)));
}

/** A section under a name that is the same in all three states; `''` is the part above the first heading. */
interface Part extends Omit<WatchSection, 'symbols'> {
  id: string;
  symbols: WatchSymbol[];
}

const names = (s: { symbols: readonly WatchSymbol[] }): string[] => s.symbols.map((x) => x.symbol);

/** Sections have no ids. The same is one of the same name, else one with the same symbols, else an only one left at its place. */
function identify(w: Watchlist, was: readonly Part[], fresh: string, made: readonly Part[] = []): Part[] {
  const parts: Part[] = w.sections.map((s) => ({ ...s, id: '?', symbols: [...s.symbols] }));
  if (parts[0]?.name === '') parts[0].id = '';
  else parts.unshift({ id: '', name: '', symbols: [] });
  const free = new Set([...was, ...made].filter((k) => k.id !== ''));
  const open = (): Part[] => parts.filter((p) => p.id === '?');
  const pair = (p: Part, k: Part | undefined): void => {
    if (!k) return;
    p.id = k.id;
    free.delete(k);
  };
  for (const p of open()) pair(p, Array.from(free).find((k) => k.name === p.name));
  for (const p of open()) {
    const own = new Set(names(p));
    const shared = (k: Part): number => names(k).filter((s) => own.has(s)).length;
    const best = Array.from(free).sort((a, b) => shared(b) - shared(a))[0];
    if (best && shared(best) > 0) pair(p, best);
  }
  for (const p of open()) {
    const k = was[parts.indexOf(p)];
    if (k && free.has(k) && was.length === parts.length && k.symbols.length === 0) pair(p, k);
  }
  open().forEach((p, i) => (p.id = `${fresh}${i}`));
  return parts;
}

/** Repeats on `theirs` what was done to a list between `base` and `mine`. */
export function mergeWatchlist(base: Watchlist, mine: Watchlist, theirs: Watchlist): Watchlist {
  if (deepEqual(base, mine) || deepEqual(mine, theirs)) return theirs;
  if (deepEqual(base, theirs)) return mine;
  const was = identify(base, [], 'b');
  const now = identify(mine, was, 'm');
  // A section made here is known to theirs when the step has been done there already.
  const out = identify(theirs, was, 't', now.filter((p) => !was.some((b) => b.id === p.id)));
  const of = (list: readonly Part[], id: string): Part | undefined => list.find((p) => p.id === id);
  const holding = (list: readonly Part[], symbol: string): Part | undefined => list.find((p) => p.symbols.some((x) => x.symbol === symbol));

  // --- Headings that went: what is below joins the section above
  for (const b of was) {
    const i = out.findIndex((p) => p.id === b.id);
    if (i < 1 || of(now, b.id)) continue;
    out[i - 1].symbols.push(...out[i].symbols);
    out.splice(i, 1);
  }
  // --- New and moved sections, behind the one they are behind here
  const place = (n: number, part: Part): void => {
    const above = now.slice(0, n).reverse().find((p) => out.some((o) => o.id === p.id));
    out.splice(out.findIndex((o) => o.id === (above?.id ?? '')) + 1, 0, part);
  };
  const moved = movedIn(was.map((p) => p.id), now.map((p) => p.id));
  now.forEach((p, n) => {
    const b = of(was, p.id);
    const o = of(out, p.id);
    if (!b && !o) {
      place(n, { ...p, symbols: [] });
      // Begun in the middle of a section, it takes along what the other device has put below that line.
      const first = p.symbols[0]?.symbol;
      const above = out[out.findIndex((x) => x.id === p.id) - 1];
      const at = above ? above.symbols.findIndex((x) => x.symbol === first) : -1;
      const own = names(p);
      const kept = now.flatMap((q) => (q === p ? [] : names(q)));
      let along = 0;
      for (let i = at; i >= 0 && i < above.symbols.length && !kept.includes(above.symbols[i].symbol); i++) {
        if (own.includes(above.symbols[i].symbol) || i === above.symbols.length - 1) along = i - at + 1;
      }
      if (along > 0) (of(out, p.id) as Part).symbols = above.symbols.splice(at, along);
    } else if (b && o) {
      if (moved.has(p.id)) {
        out.splice(out.indexOf(o), 1);
        place(n, o);
      }
      if (p.name !== b.name) o.name = p.name;
      if (Boolean(p.collapsed) !== Boolean(b.collapsed)) {
        if (p.collapsed) o.collapsed = true;
        else delete o.collapsed;
      }
    }
  });

  // --- Symbols
  const here = new Set(now.flatMap(names));
  const before = new Map(was.flatMap((p) => p.symbols.map((x) => [x.symbol, { id: p.id, x }] as const)));
  for (const p of out) p.symbols = p.symbols.filter((x) => here.has(x.symbol) || !before.has(x.symbol));
  for (const p of now) {
    const b = of(was, p.id);
    const steps = b ? movedIn(names(b), names(p)) : new Set<string>();
    const mixed = movedIn(names(of(out, p.id) ?? { symbols: [] }), names(p));
    p.symbols.forEach((x, n) => {
      const old = before.get(x.symbol);
      const at = holding(out, x.symbol);
      if (!old) {
        if (at) return;
      } else {
        // Removed there: that stays.
        if (!at) return;
        if (x.display !== old.x.display) at.symbols = at.symbols.map((y) => (y.symbol === x.symbol ? { ...y, display: x.display } : y));
        // It came into this section with a heading that went or was put in, or the other device has moved it there too.
        if (old.id === p.id ? !steps.has(x.symbol) : at.id === p.id && !mixed.has(x.symbol)) return;
      }
      const item = at?.symbols.find((y) => y.symbol === x.symbol) ?? x;
      if (at) at.symbols = at.symbols.filter((y) => y !== item);
      const above = p.symbols.slice(0, n).map((y) => y.symbol).reverse();
      // The heading may be gone there: then to where its other symbols are.
      const to = of(out, p.id) ?? above.map((s) => holding(out, s)).find((o) => o !== undefined) ?? out[out.length - 1];
      const own = names(to);
      const next = above.find((s) => own.includes(s));
      to.symbols.splice(next === undefined ? 0 : own.indexOf(next) + 1, 0, item);
    });
  }

  if (out[0].symbols.length === 0 && (out.length > 1 || theirs.sections[0]?.name !== '')) out.shift();
  return { ...theirs, name: mine.name === base.name ? theirs.name : mine.name, sections: out.map(({ id: _, ...s }) => s) };
}

/**
 * List by list. One made here is added below the one it is below here, one deleted here goes unless
 * it was changed elsewhere meanwhile, one deleted elsewhere stays when it was changed here.
 */
export function mergeLists(base: readonly Watchlist[], mine: readonly Watchlist[], theirs: readonly Watchlist[]): Watchlist[] {
  const of = (lists: readonly Watchlist[], id: string): Watchlist | undefined => lists.find((w) => w.id === id);
  const out: Watchlist[] = [];
  for (const w of theirs) {
    const was = of(base, w.id);
    const own = of(mine, w.id);
    if (own) out.push(was ? mergeWatchlist(was, own, w) : w);
    else if (!was || !deepEqual(was, w)) out.push(w);
  }
  mine.forEach((w, i) => {
    if (of(theirs, w.id)) return;
    const was = of(base, w.id);
    if (was && deepEqual(was, w)) return;
    const above = mine.slice(0, i).reverse().find((x) => of(out, x.id));
    out.splice(above ? out.findIndex((x) => x.id === above.id) + 1 : 0, 0, w);
  });
  // Never none at all, as when each side deleted what the other kept.
  return out.length > 0 ? out : [...theirs];
}

/** Names in an order that matters little, like favourites: what was added and removed here is done again. */
function mergeNames(base: unknown, mine: unknown, theirs: unknown): string[] {
  const list = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : []);
  const [b, m, t] = [list(base), list(mine), list(theirs)];
  return [...t.filter((x) => m.includes(x) || !b.includes(x)), ...m.filter((x) => !b.includes(x) && !t.includes(x))];
}

type Flags = Record<string, string[]>;
/** Symbols by colour, in the order of the user; a symbol has one colour at most, and one given here wins. */
export function mergeFlags(base: unknown, mine: unknown, theirs: unknown): Flags {
  const [b, m, t] = [base, mine, theirs].map((v) => (v ?? {}) as Flags);
  const as = (l: string[] | undefined): Watchlist => ({ id: '', name: '', sections: [{ name: '', symbols: (l ?? []).map((symbol) => ({ symbol })) }] });
  const colour = (f: Flags, s: string): string | undefined => Object.keys(f).find((c) => f[c].includes(s));
  const given = new Map(Object.values(m).flat().filter((s) => colour(m, s) !== colour(b, s)).map((s) => [s, colour(m, s)]));
  const out: Flags = {};
  for (const c of new Set([...Object.keys(t), ...Object.keys(m)])) {
    const list = mergeWatchlist(as(b[c]), as(m[c]), as(t[c])).sections.flatMap(names).filter((s) => (given.get(s) ?? c) === c);
    if (list.length > 0) out[c] = list;
  }
  return out;
}

const PREFS: Record<string, (base: unknown, mine: unknown, theirs: unknown) => unknown> = {
  'watch.flags': mergeFlags,
  'watch.favorites': mergeNames,
};

/** Fields changed here since `base` win, everything else follows the remote. */
export function mergeState(base: AppState, mine: AppState, theirs: AppState): AppState {
  const pick = <K extends keyof AppState>(k: K): AppState[K] => (deepEqual(base[k], mine[k]) ? theirs[k] : mine[k]);
  const prefs = { ...theirs.prefs };
  for (const k of new Set([...Object.keys(base.prefs), ...Object.keys(mine.prefs)])) {
    if (deepEqual(base.prefs[k], mine.prefs[k])) continue;
    const both = PREFS[k];
    if (both) prefs[k] = both(base.prefs[k], mine.prefs[k], theirs.prefs[k]);
    else if (mine.prefs[k] === undefined) delete prefs[k];
    else prefs[k] = mine.prefs[k];
  }
  return {
    ...theirs,
    activeWatchlist: pick('activeWatchlist'),
    watchlists: deepEqual(base.watchlists, mine.watchlists) ? theirs.watchlists : mergeLists(base.watchlists, mine.watchlists, theirs.watchlists),
    activeLayout: pick('activeLayout'),
    prefs,
  };
}
