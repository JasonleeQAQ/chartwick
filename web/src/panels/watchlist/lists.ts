import { prefs } from '../../core/store';
import type { Watchlist } from '../../net/types';
import { watchlists } from './service';

const RECENT = 'watch.recent';
const FAVORITES = 'watch.favorites';
/** The server keeps 50 lists; a menu shows this many. */
const MOST_RECENT = 10;

const known = (key: string): Watchlist[] => prefs.get<string[]>(key, []).flatMap((id) => watchlists.get(id) ?? []);

/** Lists by when they were open last, the open one first. */
export const recent = {
  list(): Watchlist[] {
    const open = watchlists.active();
    return [...(open ? [open] : []), ...known(RECENT).filter((w) => w.id !== open?.id)];
  },
  add(id: string): void {
    // Ids of deleted lists go with the next change.
    const next = [id, ...recent.list().map((w) => w.id).filter((x) => x !== id)].slice(0, MOST_RECENT);
    prefs.set(RECENT, next);
  },
};

export const favorites = {
  list: (): Watchlist[] => known(FAVORITES),
  has: (id: string): boolean => prefs.get<string[]>(FAVORITES, []).includes(id),
  toggle(id: string): void {
    const now = favorites.list().map((w) => w.id);
    prefs.set(FAVORITES, now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
  },
};
