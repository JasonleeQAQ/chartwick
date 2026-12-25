import { one } from '../../core/names';
import { sameId } from '../../indicators/other-names';
import { isPhone } from '../../ui/dom';
import type { EditorLook } from './host';

export interface Draft {
  id: string | null;
  name: string;
  /** As it stands in the editor, and as it was saved last */
  source: string;
  saved: string;
  readOnly: boolean;
  /** Offset of the cursor */
  at: number;
}

const DRAFT = one('pine.draft');
const RECENT = 'chartwick.pine.recent';
const LOOK = 'chartwick.pine.look';

const read = <T>(key: string): T | null => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
};
const write = (key: string, v: unknown): void => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // No room or no storage: the text then lives in the editor only.
  }
};

/** What was in the editor last; it survives a reload of the page. */
export const drafts = {
  get(): Draft | null {
    const d = read<Draft>(DRAFT);
    return d && typeof d.source === 'string' && typeof d.name === 'string' ? d : null;
  },
  set: (d: Draft): void => write(DRAFT, d),
};

/** How the text is shown on this device */
export const editorLook = {
  // Safari zooms into fields with smaller text.
  get: (): EditorLook => ({ wrap: isPhone(), ruler: false, map: false, size: isPhone() ? 16 : 13, ...read<Partial<EditorLook>>(LOOK) }),
  set: (v: EditorLook): void => write(LOOK, v),
};

/** Ids of the scripts opened last, newest first */
export const recentScripts = {
  list: (): string[] => read<string[]>(RECENT) ?? [],
  add: (id: string): void => write(RECENT, [id, ...recentScripts.list().filter((x) => !sameId(x, id))].slice(0, 10)),
};
