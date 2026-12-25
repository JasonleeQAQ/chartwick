import type { DocKind } from '../net/types';
import { one } from './names';

/** A document that the server does not have as it is here */
export interface KeptDoc {
  kind: DocKind;
  id: string;
  data: unknown;
  /** What the server had when the changes began; missing for what is merged without it */
  base?: unknown;
  /** When it was kept, in seconds */
  at?: number;
  /**
   * It was on its way over a good connection when the page went, and made on this revision: the server very probably
   * has it. Missing when it is known to have failed.
   */
  sent?: number;
}

export const KEY = one('unsent.doc.');
const place = (page: string, d: Pick<KeptDoc, 'kind' | 'id'>): string => `${KEY}${page}/${d.kind}/${d.id}`;

/** Documents that did not reach the server, in the browser: closing the page while there is no connection loses nothing. */
export const keptDocs = {
  keep(page: string, d: KeptDoc): void {
    try {
      localStorage.setItem(place(page, d), JSON.stringify({ data: d.data, base: d.base, at: Date.now() / 1000, sent: d.sent }));
    } catch {
      // No room or no storage: the page still has it.
    }
  },
  drop(page: string, d: Pick<KeptDoc, 'kind' | 'id'>): void {
    try {
      localStorage.removeItem(place(page, d));
    } catch {
      // Nothing was kept then either.
    }
  },
};
