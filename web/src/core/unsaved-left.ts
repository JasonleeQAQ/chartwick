import { tooOld } from './too-old';
import { UNSAVED, readUnsaved, type Unsaved } from './unsaved';

/** The tag after the next save */
const after = (tag: string): string => tag.replace(/\d+$/, (n) => String(Number(n) + 1));

/**
 * What pages could not save, this one before signing in again too, each once. `tag` is that of the state this page
 * began with. What very probably arrived is left out, so that it is not done again on what was saved after it. With one
 * save since, that was this one and nothing changes, or it was refused because of that one.
 */
export function takeUnsaved(tag: string): Unsaved[] {
  const out: Unsaved[] = [];
  try {
    for (const k of Object.keys(localStorage).filter((x) => x.startsWith(UNSAVED))) {
      const u = readUnsaved(k);
      localStorage.removeItem(k);
      if (u?.base?.version !== 2 || u.state?.version !== 2 || tooOld(u.at)) continue;
      if (u.sent === undefined || [u.sent, after(u.sent)].includes(tag)) out.push(u);
    }
  } catch {
    return out;
  }
  return out;
}
