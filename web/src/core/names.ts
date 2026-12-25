/** Names from before the program was called Chartwick */
export const BEFORE = 'openbar.';
const NAME = 'chartwick.';
/** For each old name a print of what was taken over from it last */
const TAKEN = `${NAME}taken`;
/** What the server does not have yet, what is being written, and the wish to sign out: see `one` */
const ONCE = /^(unsaved\.|unsent\.|portfolio\.unsent\.|pine\.draft$|signout$)/;

const print = (v: string): string => {
  let n = 0;
  for (let i = 0; i < v.length; i++) n = (Math.imul(n, 31) + v.charCodeAt(i)) | 0;
  return `${v.length}.${n}`;
};

/** False when there is no room. Before that the one at `from` goes, which takes as much. */
function copy(at: Storage, from: string, to: string, v: string): boolean {
  try {
    at.setItem(to, v);
  } catch {
    at.removeItem(from);
    try {
      at.setItem(to, v);
    } catch {
      at.setItem(from, v);
      return false;
    }
  }
  return true;
}

/**
 * Brings what lies under the old names to ours, and says which name `one` has here. The old ones stay for now:
 * a page that was loaded before may still write there. What has changed there since it was taken over, or is gone, is the
 * later word. What has not does not come back, whatever was done here since.
 */
function takeOver(at: Storage): string {
  const names = (of: string): string[] => Object.keys(at).filter((k) => k.startsWith(of)).map((k) => k.slice(of.length));
  const old = names(BEFORE);
  const text = at.getItem(TAKEN);
  if (old.length === 0 && text === null) return NAME;
  let taken: Record<string, string | undefined> = {};
  try {
    taken = { ...(JSON.parse(text ?? '{}') as typeof taken) };
  } catch {
    // Damaged: then what is here stays, and only what is missing comes.
  }
  for (const k of new Set([...old, ...Object.keys(taken)])) {
    if (ONCE.test(k)) continue;
    const v = at.getItem(BEFORE + k);
    const now = v === null ? undefined : print(v);
    if (taken[k] === now) continue;
    if (v === null) at.removeItem(NAME + k);
    else if ((taken[k] !== undefined || at.getItem(NAME + k) === null) && !copy(at, BEFORE + k, NAME + k, v)) continue;
    taken[k] = at.getItem(BEFORE + k) === null ? undefined : now;
  }
  const next = JSON.stringify(taken);
  try {
    if (next !== text) at.setItem(TAKEN, next);
  } catch {
    // No room: the next time what is here stays.
  }
  if (old.length === 0) return NAME;
  // One that is in both places has two texts: the second comes when the first is gone.
  for (const k of names(NAME)) {
    const v = ONCE.test(k) ? at.getItem(NAME + k) : null;
    const there = at.getItem(BEFORE + k);
    // The same in both: a page was stopped just here.
    if (v !== null && (there === v || (there === null && copy(at, NAME + k, BEFORE + k, v)))) at.removeItem(NAME + k);
  }
  return BEFORE;
}

let first = NAME;
for (const kind of ['sessionStorage', 'localStorage'] as const) {
  try {
    first = takeOver(window[kind]);
  } catch {
    // Blocked: then there is nothing.
  }
}

/**
 * The full name of what must be there once only. In a browser with old names it keeps its old one for now: a
 * page that was loaded before may still write there, and both then find the same, so nothing is sent twice.
 */
export const one = (name: string): string => first + name;

/** The name without what all of ours begin with, also with a name from before; undefined for what is not ours */
export const bare = (key: string): string | undefined => [NAME, BEFORE].flatMap((x) => (key.startsWith(x) ? [key.slice(x.length)] : []))[0];
