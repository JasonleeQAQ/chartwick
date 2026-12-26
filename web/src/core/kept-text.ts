import { one } from './names';
import { page } from './page';

/** A text that is being written, and the one that was there before */
export interface KeptText {
  text: string;
  old: string;
  /** When it was written, in seconds */
  at?: number;
}

const KEY = one('unsent.text.');

/** What is being written in a dialog, in the browser until it is stored or the user closes the dialog: a page may be signed out or loaded again under it. */
export const keptText = {
  get(id: string): KeptText | null {
    try {
      const v = JSON.parse(localStorage.getItem(KEY + id) ?? 'null') as KeptText | null;
      return typeof v?.text === 'string' && typeof v.old === 'string' ? v : null;
    } catch {
      return null;
    }
  },
  set(id: string, v: KeptText): void {
    try {
      localStorage.setItem(KEY + id, JSON.stringify({ ...v, at: Date.now() / 1000 }));
    } catch {
      // No room or no storage: the dialog still has it.
    }
  },
  /** The dialog is closed. When that is only because the page goes, the text stays. */
  drop(id: string): void {
    if (page.leaving) return;
    try {
      localStorage.removeItem(KEY + id);
    } catch {
      // Nothing was kept then either.
    }
  },
};
