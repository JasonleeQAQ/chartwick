import { shortSymbol } from '../../core/format';
import { getLang, t } from '../../core/i18n';
import { prefs, store, type AppState } from '../../core/store';
import type { Watchlist, WatchSymbol } from '../../net/types';
import './messages';

export const labelOf = (x: WatchSymbol): string => x.display || shortSymbol(x.symbol);

export const holds = (w: Watchlist | undefined, symbol: string): boolean => w?.sections.some((s) => s.symbols.some((x) => x.symbol === symbol)) ?? false;

/** Symbols by colour. The server reads it too: the symbols of a colour are the list `flag:<colour>`. */
export const FLAGS = 'watch.flags';
/** Colour whose list is open instead of `activeWatchlist`, or the id of a hot list */
export const FLAG_LIST = 'watch.flagList';
export const COLOURS = ['red', 'blue', 'green', 'orange', 'purple', 'cyan', 'pink'] as const;
export type Colour = (typeof COLOURS)[number];
/** The same in the dark and in the light */
export const COLOUR: Record<Colour, string> = { red: '#e53945', blue: '#2f7df6', green: '#35a552', orange: '#f08a24', purple: '#8e4fd0', cyan: '#14a7b8', pink: '#e0569b' };
export type Flags = Partial<Record<Colour, string[]>>;

const colourOf = (id: string | undefined): Colour | undefined => COLOURS.find((c) => id === `flag:${c}`);
export const isFlagList = (id: string | undefined): boolean => colourOf(id) !== undefined;

/** Lists of what moves in a market, `hot:stocks:gainers`: they are open like that of a colour, and nobody can change them. */
export const isHotList = (id: string | undefined): boolean => id?.startsWith('hot:') ?? false;
const coming = new Map<string, Watchlist>();
/** Who has them is loaded after the first picture. */
export const hotLists: { of(id: string): Watchlist | undefined } = {
  of(id) {
    if (!coming.has(id)) coming.set(id, { id, name: '…', sections: [] });
    return coming.get(id);
  },
};

/** The same object as long as nothing changed, so that it can be compared. */
const made = new Map<Colour, { of: string[] | undefined; lang: string; list: Watchlist }>();
function flagList(c: Colour, s: AppState): Watchlist {
  const of = (s.prefs[FLAGS] as Flags | undefined)?.[c];
  const known = made.get(c);
  if (known && known.of === of && known.lang === getLang()) return known.list;
  const list = { id: `flag:${c}`, name: t(`watch.flag.list.${c}`), sections: [{ name: '', symbols: (of ?? []).map((symbol) => ({ symbol })) }] };
  made.set(c, { of, lang: getLang(), list });
  return list;
}

/** The user's lists, to look at. What changes them is in edits.ts, which the first screen does without. */
export const watchlists = {
  all: (): readonly Watchlist[] => store.get().watchlists,

  /** One for every colour that has symbols */
  flagged: (): Watchlist[] => COLOURS.filter((c) => (prefs.get<Flags>(FLAGS, {})[c]?.length ?? 0) > 0).map((c) => flagList(c, store.get())),

  get(id: string | undefined, s: AppState = store.get()): Watchlist | undefined {
    if (id === undefined) return watchlists.active(s);
    if (isHotList(id)) return hotLists.of(id);
    const c = colourOf(id);
    return c ? flagList(c, s) : s.watchlists.find((w) => w.id === id);
  },

  active(s: AppState = store.get()): Watchlist | undefined {
    const other = String(s.prefs[FLAG_LIST]);
    const hot = isHotList(other) && hotLists.of(other);
    if (hot) return hot;
    const c = colourOf(`flag:${other}`);
    return c ? flagList(c, s) : (s.watchlists.find((w) => w.id === s.activeWatchlist) ?? s.watchlists[0]);
  },

  symbols: (id?: string): string[] => watchlists.get(id)?.sections.flatMap((s) => s.symbols.map((x) => x.symbol)) ?? [],

  has: (symbol: string): boolean => holds(watchlists.active(), symbol),
};
