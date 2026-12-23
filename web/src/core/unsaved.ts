import type { AppState } from '../net/types';
import { deepEqual } from './equal';

/** What the server does not have yet, kept in the browser so that closing the page while offline loses nothing. */
export interface Unsaved {
  base: AppState;
  state: AppState;
}

const KEY = 'chartwick.unsaved.';

function read(key: string): Unsaved | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as Unsaved | null;
  } catch {
    return null;
  }
}

export const unsaved = {
  keep(id: string, u: Unsaved): void {
    try {
      localStorage.setItem(KEY + id, JSON.stringify(u));
    } catch {
      // No room or no storage: the page still has it.
    }
  },
  /** `saved` is what the server has now: something done after that stays. */
  drop(id: string, saved?: AppState): void {
    try {
      if (saved && !deepEqual(read(KEY + id)?.state, saved)) return;
      localStorage.removeItem(KEY + id);
    } catch {
      // Nothing was kept then either.
    }
  },
  /** What pages could not save, this one before signing in again too, each once. */
  take(): Unsaved[] {
    const out: Unsaved[] = [];
    try {
      for (const k of Object.keys(localStorage).filter((x) => x.startsWith(KEY))) {
        const u = read(k);
        localStorage.removeItem(k);
        if (u?.base?.version === 2 && u.state?.version === 2) out.push(u);
      }
    } catch {
      return out;
    }
    return out;
  },
};
