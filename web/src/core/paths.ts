import { isObj, type Obj } from './equal';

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
