import { deepEqual } from './equal';

/** A stored thing that could not be taken over. It goes back to its place whenever its surroundings are stored. */
export interface Left {
  /** Where it was; an entry of a list goes by its key */
  path: readonly string[];
  raw: unknown;
  /** What is in its place; when that is another, the user has changed it */
  now?: unknown;
  /** Place in the list at `path`, of an entry that is missing as a whole */
  at?: number;
  /** What it threw */
  error?: string;
}

type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether a value can be used, or that of each field; `*` stands for every other name. */
export type Shape = ((v: unknown) => boolean) | { readonly [field: string]: Shape };

/**
 * What of a stored value can be used. The rest is added to `left`, except null, which says nothing.
 * Fields without a shape stay as they are: a newer version may have written them.
 */
export function vet(v: unknown, shape: Shape, path: readonly string[], left: Left[]): unknown {
  if (v === undefined || v === null) return undefined;
  if (typeof shape === 'function' ? shape(v) : isObj(v)) {
    if (typeof shape === 'function') return v;
    return Object.fromEntries(
      Object.entries(v as Obj).flatMap(([k, x]) => {
        const s = Object.hasOwn(shape, k) ? shape[k] : shape['*'];
        const y = s ? vet(x, s, [...path, k], left) : x;
        return y === undefined ? [] : [[k, y]];
      }),
    );
  }
  left.push({ path, raw: v });
  return undefined;
}

const keyOf = (v: unknown): unknown => (isObj(v) ? (v.key ?? v.id) : undefined);

const GONE = Symbol('gone');

/** What is at a path; GONE when the entry of a list that it goes through is not there. */
function valueAt(state: unknown, path: readonly string[]): unknown {
  let cur = state;
  for (const k of path) {
    if (Array.isArray(cur)) {
      const entry: unknown = cur.find((x) => keyOf(x) === k);
      if (entry === undefined) return GONE;
      cur = entry;
    } else cur = isObj(cur) && Object.hasOwn(cur, k) ? cur[k] : undefined;
  }
  return cur;
}

/** Takes note of what the state has in their places. */
export const noteLeft = (state: unknown, left: readonly Left[]): Left[] => left.map((l) => (l.at === undefined ? { ...l, now: valueAt(state, l.path) } : l));

/** Whether what stands in its place is still what was put there for it. */
function untouched(state: unknown, l: Left): boolean {
  const now = valueAt(state, l.path);
  return now !== GONE && (l.at !== undefined || deepEqual(now, l.now));
}

/** Those that still belong into the state: the user has neither changed nor removed them. */
export const stillLeft = (state: unknown, left: readonly Left[]): Left[] => left.filter((l) => untouched(state, l));

function put(o: unknown, [k, ...rest]: readonly string[], l: Left): unknown {
  if (k === undefined) {
    if (l.at === undefined) return l.raw;
    const list = Array.isArray(o) ? o.slice() : [];
    list.splice(l.at, 0, l.raw);
    return list;
  }
  if (Array.isArray(o)) return o.map((x) => (keyOf(x) === k ? put(x, rest, l) : x));
  const obj = isObj(o) ? o : {};
  return { ...obj, [k]: put(obj[k], rest, l) };
}

/** The state as it is to be stored: with everything that could not be taken over where it was. */
export const putBack = <T>(state: T, left: readonly Left[] = []): T =>
  left.reduce<unknown>((s, l) => (l.raw === undefined ? s : put(s, l.path, l)), state) as T;
