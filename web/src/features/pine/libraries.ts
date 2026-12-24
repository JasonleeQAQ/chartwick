import { listScripts } from '../../net/api';
import { libraryName, type Library } from './lang/imports';

let known: readonly Library[] = [];
let turn = 0;

/** The user's own libraries, for the suggestions behind `import` and behind the name of one. */
export const libraries = {
  all: (): readonly Library[] => known,
  /** Asked for when an editor opens, and after a script was saved in it. */
  async load(): Promise<void> {
    const mine = ++turn;
    try {
      const list = (await listScripts()).filter((s) => s.kind === 'library').sort((a, b) => b.updatedAt - a.updatedAt);
      if (mine === turn) known = list.map((s) => ({ name: libraryName(s.source) ?? s.name, version: s.version ?? 1, source: s.source }));
    } catch {
      // Only suggestions: the script is compiled without them.
    }
  },
};
