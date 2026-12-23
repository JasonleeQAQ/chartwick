const STEPS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** Index the key goes to among `n` in a ring; null for a key that moves nothing. `at` is -1 for none. */
export function step(key: string, at: number, n: number): number | null {
  if (n === 0) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  const by = STEPS[key];
  if (by === undefined) return null;
  if (at < 0) return by > 0 ? 0 : n - 1;
  return (at + by + n) % n;
}
