import type { AppState } from '../net/types';
import { deepEqual } from './equal';
import { one } from './names';

/** What the server does not have yet, kept in the browser so that closing the page while offline loses nothing; `takeUnsaved` reads it. */
export interface Unsaved {
  base: AppState;
  state: AppState;
  /** When it was kept, in seconds */
  at?: number;
  /** The tag it was sent on, when it was on its way over a good connection as the page went; see KeptDoc */
  sent?: string;
}

export const UNSAVED = one('unsaved.');

export function readUnsaved(key: string): Unsaved | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as Unsaved | null;
  } catch {
    return null;
  }
}

export const unsaved = {
  keep(id: string, u: Unsaved): void {
    try {
      localStorage.setItem(UNSAVED + id, JSON.stringify({ ...u, at: Date.now() / 1000 }));
    } catch {
      // No room or no storage: the page still has it.
    }
  },
  /** `saved` is what the server has now: something done after that stays. */
  drop(id: string, saved?: AppState): void {
    try {
      if (saved && !deepEqual(readUnsaved(UNSAVED + id)?.state, saved)) return;
      localStorage.removeItem(UNSAVED + id);
    } catch {
      // Nothing was kept then either.
    }
  },
};
