import { prefs } from '../core/store';
import { sameId } from './other-names';

const FAVORITES = 'indicatorFavorites';

export const favorites = {
  has: (id: string): boolean => prefs.get<string[]>(FAVORITES, []).some((x) => sameId(x, id)),
  toggle(id: string): void {
    const now = prefs.get<string[]>(FAVORITES, []);
    prefs.set(FAVORITES, favorites.has(id) ? now.filter((x) => !sameId(x, id)) : [...now, id]);
  },
};

const RECENT = 'indicatorRecent';

/** The last ones put on a chart, newest first */
export const recent = {
  list: (): string[] => prefs.get<string[]>(RECENT, []),
  add(id: string): void {
    prefs.set(RECENT, [id, ...recent.list().filter((x) => !sameId(x, id))].slice(0, 8));
  },
};

export const isUserScript = (id: string): boolean => id.startsWith('user:');
