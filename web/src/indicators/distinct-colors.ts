/** The different colours a list has, in order of appearance; null when there are too many to choose from. */
export function distinctColors(lists: ReadonlyArray<ReadonlyArray<string | null | undefined> | undefined>, most = 8): string[] | null {
  const seen = new Set<string>();
  for (const l of lists) {
    for (const c of l ?? []) {
      if (c) seen.add(c);
      if (seen.size > most) return null;
    }
  }
  return Array.from(seen);
}
