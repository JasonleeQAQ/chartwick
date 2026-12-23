type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deep equality for JSON-like values. A missing key equals `undefined`. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (isObj(a) && isObj(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!deepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

/** Returns `next`, reusing the parts of `prev` that did not change, so `===` tells what did. */
export function shareStructure<T>(prev: T, next: T): T {
  if (Object.is(prev, next)) return prev;
  if (Array.isArray(prev) && Array.isArray(next)) {
    const out = next.map((v, i) => (i < prev.length ? shareStructure(prev[i], v) : v));
    return (out.length === prev.length && out.every((v, i) => Object.is(v, prev[i])) ? prev : out) as T;
  }
  if (isObj(prev) && isObj(next)) {
    const out: Obj = {};
    let same = Object.keys(prev).length === Object.keys(next).length;
    for (const k of Object.keys(next)) {
      out[k] = shareStructure(prev[k], next[k]);
      if (!Object.is(out[k], prev[k])) same = false;
    }
    return (same ? prev : out) as T;
  }
  return next;
}

/** Copies `patch` over `base` recursively. Arrays and scalars replace; `undefined` is skipped. */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isObj(base) || !isObj(patch)) return (patch === undefined ? base : patch) as T;
  const out: Obj = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) out[k] = isObj(v) && isObj(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

/** The parts of `value` that differ from `base` (what has to be stored). */
export function deepDiff(base: unknown, value: unknown): unknown {
  if (!isObj(base) || !isObj(value)) return deepEqual(base, value) ? undefined : value;
  const out: Obj = {};
  for (const [k, v] of Object.entries(value)) {
    const d = deepDiff(base[k], v);
    if (d !== undefined) out[k] = d;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const k of path.split('.')) {
    if (!isObj(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

/** Returns a copy of obj with the value at a dotted path replaced. */
export function setPath<T>(obj: T, path: string, value: unknown): T {
  const [head, ...rest] = path.split('.');
  const src: Obj = isObj(obj) ? obj : {};
  return {
    ...src,
    [head]: rest.length > 0 ? setPath(src[head] ?? {}, rest.join('.'), value) : value,
  } as T;
}
