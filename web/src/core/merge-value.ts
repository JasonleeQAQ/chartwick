import { deepEqual } from './equal';
import { isObj } from './left';

/** Positions of a longest increasing run: what has kept its order. Everything else was moved. */
function stayed(order: readonly number[]): Set<number> {
  const ends: number[] = [];
  const before: number[] = [];
  order.forEach((v, i) => {
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (order[ends[mid]] < v) lo = mid + 1;
      else hi = mid;
    }
    before[i] = lo > 0 ? ends[lo - 1] : -1;
    ends[lo] = i;
  });
  const out = new Set<number>();
  for (let i = ends.at(-1) ?? -1; i >= 0; i = before[i]) out.add(i);
  return out;
}

/** The ids of `mine` that were there before and have another place among the others now. */
export function movedIn(base: readonly string[], mine: readonly string[]): Set<string> {
  const at = new Map(base.map((id, i) => [id, i]));
  const both = mine.filter((id) => at.has(id));
  const keep = stayed(both.map((id) => at.get(id) as number));
  return new Set(both.filter((_, i) => !keep.has(i)));
}

/** What an entry of a list goes by: itself when it is a name, else its key or id. */
const nameOf = (v: unknown): string | null => {
  if (typeof v === 'string') return v;
  const id = isObj(v) ? (v.key ?? v.id) : null;
  return typeof id === 'string' ? id : null;
};

/** Whether each entry of a list has a name of its own. Any other list only means something as a whole. */
function named(v: unknown): v is unknown[] {
  if (!Array.isArray(v)) return false;
  const names = v.map(nameOf);
  return !names.includes(null) && new Set(names).size === names.length;
}

/** From and to belong together: one of each side may be no range at all. */
const isRange = (v: Record<string, unknown>): boolean => 'from' in v && 'to' in v;

/** Something that only one side has: the other has removed it, which counts unless it was changed since. */
const only = (base: unknown, v: unknown): unknown => (deepEqual(base, v) ? undefined : v);

/** Entry by entry. What was added or moved here comes behind the entry it is behind here. */
function mergeRows(base: readonly unknown[], mine: readonly unknown[], theirs: readonly unknown[]): unknown[] {
  const [b, m, t] = [base, mine, theirs].map((l) => new Map(l.map((x) => [nameOf(x) as string, x] as const)));
  const names = Array.from(m.keys());
  const moved = movedIn(Array.from(b.keys()), names);
  const values = new Map<string, unknown>();
  for (const [n, x] of t) {
    const v = m.has(n) ? mergeValue(b.get(n), m.get(n), x) : only(b.get(n), x);
    if (v !== undefined) values.set(n, v);
  }
  const out = Array.from(values.keys());
  names.forEach((n, i) => {
    if (!t.has(n)) {
      const v = only(b.get(n), m.get(n));
      if (v === undefined) return;
      values.set(n, v);
    } else if (moved.has(n)) out.splice(out.indexOf(n), 1);
    else return;
    const above = names.slice(0, i).reverse().find((x) => out.includes(x));
    out.splice(above === undefined ? 0 : out.indexOf(above) + 1, 0, n);
  });
  return out.map((n) => values.get(n));
}

/**
 * Three-way merge of any stored value. What was changed here since `base` is done again on `theirs`: field by field, entry
 * by entry where the entries of a list have names; anything else that both have changed is as it is here. Doing it on a
 * value that has these changes already changes nothing.
 */
export function mergeValue(base: unknown, mine: unknown, theirs: unknown): unknown {
  if (deepEqual(base, mine) || deepEqual(mine, theirs)) return theirs;
  if (deepEqual(base, theirs)) return mine;
  if (isObj(mine) && isObj(theirs) && !isRange(mine) && !isRange(theirs)) {
    const was = isObj(base) ? base : {};
    const out: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const [b, m, t] = [was[k], mine[k], theirs[k]];
      const v = m === undefined ? only(b, t) : t === undefined ? only(b, m) : mergeValue(b, m, t);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  const was = base ?? [];
  return named(mine) && named(theirs) && named(was) ? mergeRows(was, mine, theirs) : mine;
}
