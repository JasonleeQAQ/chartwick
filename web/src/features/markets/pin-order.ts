export function readPins(raw: unknown): string[] {
  return Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === 'string' && x !== ''))] : [];
}
/** `moved` before the one that is at `to` now; the length for the end */
export function movedTo(list: readonly string[], moved: string, to: number): string[] {
  const at = list.indexOf(moved);
  if (at < 0) return [...list];
  const next = list.filter((x) => x !== moved);
  next.splice(to > at ? to - 1 : to, 0, moved);
  return next;
}
