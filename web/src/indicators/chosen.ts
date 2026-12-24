import { prefs } from '../core/store';

const FAVORITES = 'indicatorFavorites';

export const favorites = {
  has: (id: string): boolean => prefs.get<string[]>(FAVORITES, []).includes(id),
  toggle(id: string): void {
    const now = prefs.get<string[]>(FAVORITES, []);
    prefs.set(FAVORITES, now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
  },
};

const RECENT = 'indicatorRecent';

/** The last ones put on a chart, newest first */
export const recent = {
  list: (): string[] => prefs.get<string[]>(RECENT, []),
  add(id: string): void {
    prefs.set(RECENT, [id, ...recent.list().filter((x) => x !== id)].slice(0, 8));
  },
};

export const isUserScript = (id: string): boolean => id.startsWith('user:');
