import { one } from '../core/names';

const KEY = one('signout');

/** Of this session, or of all */
export type Wish = 'one' | 'all';

/** Where the browser stores nothing */
let here: Wish | null = null;

/** The wish to sign out, until the server has answered: it comes first, also when the page is opened again. */
export const wish = {
  /** When it was made in this page, in ms */
  at: 0,
  get(): Wish | null {
    try {
      return (localStorage.getItem(KEY) as Wish | null) ?? here;
    } catch {
      return here;
    }
  },
  set(w: Wish | null): void {
    wish.at = w ? Date.now() : 0;
    try {
      if (w) localStorage.setItem(KEY, w);
      else localStorage.removeItem(KEY);
      here = null;
    } catch {
      here = w;
    }
  },
};
