import { prefs } from '../core/store';

const KEY = 'layoutFavs';

/** Layouts with a star: they stand first in the list. */
export const favorites = {
  list: (): string[] => prefs.get<string[]>(KEY, []),
  has: (id: string): boolean => favorites.list().includes(id),
  toggle: (id: string): void => prefs.set(KEY, favorites.has(id) ? favorites.list().filter((x) => x !== id) : [...favorites.list(), id]),
  onChange: (fn: () => void): (() => void) => prefs.on(KEY, fn),
};
