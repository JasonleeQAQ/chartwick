import { charts } from '../../chart/host';
import { deepEqual } from '../../core/equal';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { mergeFlags, mergeLists } from '../../core/merge';
import { prefs, store, type AppState } from '../../core/store';
import type { Watchlist, WatchSection, WatchSymbol } from '../../net/types';
import { toast } from '../../ui/toast';
import { inOrder } from './arrange';
import { recent } from './lists';
import './later-messages';
import { count, isBare } from './model';
import { dropSection, dropSymbols, LIMITS, moveSection, moveSymbols, newSection, type Place } from './moves';
import { COLOURS, FLAG_LIST, FLAGS, holds, isFlagList, isHotList, labelOf, watchlists, type Colour, type Flags } from './service';

const LAST_COLOUR = 'watch.flagLast';
/** The colour given last: what the key and a click on an empty flag give. */
export const lastColour = (): Colour => prefs.get<Colour>(LAST_COLOUR, 'red');
export const colourOfSymbol = (symbol: string): Colour | undefined => COLOURS.find((c) => prefs.get<Flags>(FLAGS, {})[c]?.includes(symbol));

export type SortKey = 'symbol' | 'last' | 'chg';

const newId = (): string => `wl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

interface Lists extends Pick<AppState, 'watchlists' | 'activeWatchlist'> {
  flags: Flags;
}
const take = (): Lists => ({ watchlists: store.get().watchlists, activeWatchlist: store.get().activeWatchlist, flags: prefs.get<Flags>(FLAGS, {}) });
/** Whether a section is closed is no change of a list. */
const content = (l: Lists): unknown => [l.flags, l.watchlists.map((w) => ({ ...w, sections: w.sections.map((s) => ({ ...s, collapsed: undefined })) }))];

/** Does what leads from one state of the lists to the other again, or takes it back, on what they are now: another device may have changed them. */
function go(from: Lists, to: Lists): void {
  store.update((s) => {
    const had = new Set(s.watchlists.map((w) => w.id));
    s.watchlists = structuredClone(mergeLists(from.watchlists, to.watchlists, s.watchlists));
    s.prefs[FLAGS] = mergeFlags(from.flags, to.flags, s.prefs[FLAGS]);
    // A list that comes back is opened again; one that goes may have been the open one.
    const there = (id: string): boolean => s.watchlists.some((w) => w.id === id);
    if (s.watchlists.some((w) => !had.has(w.id)) || !there(s.activeWatchlist)) s.activeWatchlist = there(to.activeWatchlist) ? to.activeWatchlist : (s.watchlists[0]?.id ?? '');
  });
}

/** Changes lists as one step that can be undone; `offer` says what was done and has a button that undoes it. */
function step(label: string, fn: (s: AppState) => void, offer?: string): void {
  const before = take();
  store.update(fn);
  const after = take();
  if (deepEqual(content(before), content(after))) return;
  const entry = { label: t(label), undo: () => go(after, before), redo: () => go(before, after) };
  const stack = charts.host?.undo;
  stack?.push(entry);
  if (!offer) return;
  toast({
    title: offer,
    action: {
      label: t('watch.undo'),
      // The last step goes from the stack; one with others after it is only taken back.
      run: () => (stack?.last === entry ? stack.undo() : entry.undo()),
    },
  });
}

/** Changes one list of the draft. That of a colour is made of the flags: what comes into it gets the colour, what goes loses it. */
function change(s: AppState, id: string | undefined, fn: (w: Watchlist) => void): void {
  if (isHotList(id)) return;
  if (!isFlagList(id)) {
    const w = s.watchlists.find((x) => x.id === id);
    if (w) fn(w);
    return;
  }
  const w = structuredClone(watchlists.get(id, s)) as Watchlist;
  fn(w);
  const own = w.sections.flatMap((x) => x.symbols.map((y) => y.symbol));
  paint(s, own, id?.slice(5) as Colour, true);
}

/** Gives symbols a colour, or takes theirs away; `only`: the colour has these and no others, in this order. */
function paint(s: AppState, symbols: readonly string[], colour: Colour | null, only = false): void {
  const set = new Set(symbols);
  const old = (s.prefs[FLAGS] ?? {}) as Flags;
  const next: Flags = {};
  for (const c of COLOURS) {
    const kept = (old[c] ?? []).filter((x) => !set.has(x) || (c === colour && !only));
    const list = c !== colour ? kept : only ? [...symbols] : [...kept, ...symbols.filter((x) => !kept.includes(x))];
    if (list.length > 0) next[c] = list;
  }
  s.prefs[FLAGS] = next;
}

const full = (key: string, n: number): false => {
  toast({ title: t(key, { n: n.toLocaleString('en-US') }), kind: 'error' });
  return false;
};

/** Whether n more symbols fit into a list, and into all of them. */
function fits(w: Watchlist | undefined, n: number): boolean {
  if (count(w) + n > LIMITS.symbols) return full('watch.full.symbols', LIMITS.symbols);
  if (!isFlagList(w?.id) && watchlists.all().reduce((sum, x) => sum + count(x), 0) + n > LIMITS.total) return full('watch.full.total', LIMITS.total);
  return true;
}

/** Opens a list, a colour's or another. */
function show(s: AppState, id: string): void {
  if (isHotList(id)) s.prefs[FLAG_LIST] = id;
  else if (isFlagList(id)) s.prefs[FLAG_LIST] = id.slice(5);
  else {
    s.activeWatchlist = id;
    delete s.prefs[FLAG_LIST];
  }
}

export const edits = {
  /** One step to undo: a colour for these symbols, or none. */
  flag(symbols: readonly string[], colour: Colour | null): void {
    const now = colour ? (prefs.get<Flags>(FLAGS, {})[colour] ?? []) : [];
    if (colour && new Set([...now, ...symbols]).size > LIMITS.symbols) return void full('watch.full.symbols', LIMITS.symbols);
    step('watch.undo.flag', (s) => paint(s, symbols, colour));
    if (colour) prefs.set(LAST_COLOUR, colour);
  },

  unflagAll: (): void => step('watch.undo.flag', (s) => void (s.prefs[FLAGS] = {}), t('watch.done.unflag')),

  /** Changes one list, the open one by default. */
  list(label: string, fn: (w: Watchlist) => void, id = watchlists.active()?.id, offer?: string): void {
    if (isHotList(id)) return void toast({ title: t('watch.hot.fixed') });
    step(label, (s) => change(s, id, fn), offer);
  },

  open(id: string): void {
    if (!watchlists.get(id)) return;
    // First, so that the one open until now is remembered too.
    recent.add(id);
    store.update((s) => show(s, id));
  },

  /** One more list; undefined when there are too many. */
  make(name: string, sections: readonly WatchSection[] = [newSection()], open = true): string | undefined {
    if (watchlists.all().length >= LIMITS.lists) return void full('watch.full.lists', LIMITS.lists);
    if (!fits(undefined, count({ sections: [...sections] }))) return;
    const w = { id: newId(), name, sections: structuredClone([...sections]) };
    if (open) recent.add(w.id);
    step('watch.undo.make', (s) => {
      s.watchlists.push(w);
      if (open) show(s, w.id);
    });
    return w.id;
  },

  remove(id: string): void {
    const gone = watchlists.get(id)?.name ?? '';
    step('watch.undo.delete', (s) => {
      if (s.watchlists.length < 2) return;
      s.watchlists = s.watchlists.filter((x) => x.id !== id);
      if (s.activeWatchlist !== id) return;
      const next = recent.list().find((x) => x.id !== id && !isFlagList(x.id) && !isHotList(x.id)) ?? s.watchlists[0];
      s.activeWatchlist = next.id;
    }, t('watch.done.delete', { name: gone }));
  },

  /** Those the list does not have yet, to a place: by default the top. Says how many were added; -1 when they do not fit. */
  add(symbols: ReadonlyArray<WatchSymbol | string>, to: { id?: string; section?: number; after?: string; offer?(n: number): string } = {}): number {
    const w = watchlists.get(to.id);
    if (!w) return 0;
    const seen = new Set<string>();
    const fresh = symbols
      .map((x) => (typeof x === 'string' ? { symbol: x } : x))
      .filter((x) => !holds(w, x.symbol) && !seen.has(x.symbol) && seen.add(x.symbol))
      .map((x) => ({ symbol: x.symbol, display: x.display || shortSymbol(x.symbol) }));
    if (fresh.length === 0) return 0;
    if (isHotList(w.id)) {
      toast({ title: t('watch.hot.fixed') });
      return -1;
    }
    if (!fits(w, fresh.length)) return -1;
    edits.list(
      'watch.undo.add',
      (d) => {
        if (d.sections.length === 0) d.sections.push(newSection());
        const s = d.sections.find((x) => x.symbols.some((y) => y.symbol === to.after)) ?? d.sections[to.section ?? 0] ?? d.sections[0];
        s.symbols.splice(s.symbols.findIndex((y) => y.symbol === to.after) + 1, 0, ...fresh);
      },
      w.id,
      to.offer?.(fresh.length),
    );
    return fresh.length;
  },

  /** Sections of a file into the open list: those of the same name are filled up, others come after the last. Says how many symbols are new. */
  join(sections: readonly WatchSection[]): number {
    const w = watchlists.active();
    if (!w || isHotList(w.id)) return 0;
    const fresh = sections.map((s) => ({ ...s, symbols: s.symbols.filter((x) => !holds(w, x.symbol)) }));
    const n = count({ sections: fresh });
    if (!fits(w, n)) return -1;
    if (new Set([...w.sections, ...sections].map((s) => s.name)).size > LIMITS.sections) {
      full('watch.full.sections', LIMITS.sections);
      return -1;
    }
    edits.list('watch.undo.import', (d) => {
      for (const s of fresh) {
        const there = d.sections.find((x) => x.name === s.name);
        if (there) there.symbols.push(...s.symbols);
        else d.sections.push(structuredClone(s));
      }
    });
    return n;
  },

  drop(symbols: Iterable<string>, id?: string): void {
    const gone = Array.from(symbols);
    const said = gone.length === 1 ? t('watch.done.remove', { symbol: shortSymbol(gone[0]) }) : t('watch.done.removeMany', { n: gone.length });
    edits.list('watch.undo.remove', (w) => dropSymbols(w, gone), id, said);
  },
  /** Out of the open list into another, as one step. What the other has already only goes from here. */
  transfer(symbols: Iterable<string>, id: string): void {
    const [from, to] = [watchlists.active(), watchlists.get(id)];
    if (!from || !to || from.id === to.id || [from.id, to.id].some((x) => isHotList(x) || isFlagList(x))) return;
    const gone = new Set(symbols);
    const mine = from.sections.flatMap((s) => s.symbols.filter((x) => gone.has(x.symbol)));
    const fresh = mine.filter((x) => !holds(to, x.symbol));
    if (mine.length === 0) return;
    if (count(to) + fresh.length > LIMITS.symbols) return void full('watch.full.symbols', LIMITS.symbols);
    const name = to.name || t('watch.unnamed');
    const said = mine.length === 1 ? t('watch.moveTo.done', { symbol: shortSymbol(mine[0].symbol), name }) : t('watch.moveTo.many', { n: mine.length, name });
    step('watch.undo.move', (s) => {
      change(s, from.id, (w) => dropSymbols(w, gone));
      change(s, to.id, (w) => {
        if (w.sections.length === 0) w.sections.push(newSection());
        w.sections[0].symbols.unshift(...structuredClone(fresh));
      });
    }, said);
  },
  move: (symbols: Iterable<string>, to: Place): void => edits.list('watch.undo.move', (w) => moveSymbols(w, symbols, to)),
  clear: (id?: string): void => edits.list('watch.undo.clear', (w) => w.sections.forEach((s) => (s.symbols = [])), id, t('watch.done.clear')),

  /** One step up or down inside its section, or to its ends. */
  shift(symbols: readonly string[], to: 'up' | 'down' | 'top' | 'bottom'): void {
    edits.list('watch.undo.move', (w) => {
      const set = new Set(symbols);
      w.sections.forEach((s, section) => {
        const at = s.symbols.flatMap((x, i) => (set.has(x.symbol) ? [i] : []));
        if (at.length === 0) return;
        const rest = s.symbols.filter((x) => !set.has(x.symbol));
        // How many of the others are above.
        const above = { up: at[0] - 1, down: at[at.length - 1] + 2 - at.length, top: 0, bottom: rest.length }[to];
        const before = rest[Math.max(0, above)]?.symbol ?? null;
        moveSymbols(w, s.symbols.filter((x) => set.has(x.symbol)).map((x) => x.symbol), { section, before });
      });
    });
  },

  label(symbol: string, display: string): void {
    edits.list('watch.undo.label', (w) => {
      for (const s of w.sections) for (const x of s.symbols) if (x.symbol === symbol) x.display = display;
    });
  },

  /** A new section, at the end or before the one at `at`. */
  addSection(name: string, at?: number): boolean {
    if (isHotList(watchlists.active()?.id)) return false;
    if ((watchlists.active()?.sections.length ?? 0) >= LIMITS.sections) return full('watch.full.sections', LIMITS.sections);
    edits.list('watch.undo.section', (w) => {
      if (w.sections.length === 1 && isBare(w, 0) && w.sections[0].symbols.length === 0) w.sections = [newSection(name)];
      else w.sections.splice(at ?? w.sections.length, 0, newSection(name));
    });
    return true;
  },

  /** The row and all below it in its section get a heading of their own. */
  split(symbol: string, name: string): void {
    if ((watchlists.active()?.sections.length ?? 0) >= LIMITS.sections) return void full('watch.full.sections', LIMITS.sections);
    edits.list('watch.undo.section', (w) => {
      const i = w.sections.findIndex((s) => s.symbols.some((x) => x.symbol === symbol));
      if (i < 0) return;
      const s = w.sections[i];
      const rest = s.symbols.splice(s.symbols.findIndex((x) => x.symbol === symbol));
      w.sections.splice(i + 1, 0, { name, symbols: rest });
      if (isBare(w, 0) && w.sections[0].symbols.length === 0) w.sections.shift();
    });
  },

  dropSection(i: number): void {
    const name = watchlists.active()?.sections[i]?.name ?? '';
    edits.list('watch.undo.section', (w) => dropSection(w, i), undefined, t('watch.done.section', { name }));
  },
  moveSection: (from: number, to: number): void => edits.list('watch.undo.move', (w) => moveSection(w, from, to)),

  /** Closed sections are remembered with the list; no step to undo. */
  collapse(shut: boolean, sections?: readonly number[]): void {
    store.update((d) => {
      const w = isFlagList(watchlists.active(d)?.id) || isHotList(watchlists.active(d)?.id) ? undefined : watchlists.active(d);
      w?.sections.forEach((s, i) => {
        if (isBare(w, i) || (sections && !sections.includes(i))) return;
        if (shut) s.collapsed = true;
        else delete s.collapsed;
      });
    });
  },

  /** Sorts every section, or one of them, for good. */
  sort(key: SortKey, desc: boolean, quote: (s: string) => { last: number; chg: number } | undefined, section?: number): void {
    const value = (x: WatchSymbol): number | string | undefined => (key === 'symbol' ? labelOf(x).toUpperCase() : quote(x.symbol)?.[key]);
    edits.list('watch.undo.sort', (w) =>
      w.sections.forEach((s, i) => {
        if (section !== undefined && i !== section) return;
        s.symbols = inOrder(s.symbols, value, desc);
      }),
      undefined,
      t('watch.done.sort'),
    );
  },
};

const OLD_KEY = 'chartwick.watch.collapsed';

/** Closed sections were a matter of the browser once; this takes them along. */
export function adoptCollapsed(): void {
  let names: unknown;
  try {
    names = JSON.parse(localStorage.getItem(OLD_KEY) ?? 'null');
    localStorage.removeItem(OLD_KEY);
  } catch {
    return;
  }
  if (!Array.isArray(names)) return;
  store.update((d) => {
    for (const w of d.watchlists) for (const s of w.sections) if (names.includes(`${w.id}:${s.name}`)) s.collapsed = true;
  });
}
