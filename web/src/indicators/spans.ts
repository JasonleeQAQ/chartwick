import type { IntervalClass, IntervalSpans } from '../chart/state';
import { readInterval, type IntervalUnit } from '../core/time';

interface ClassInfo {
  id: IntervalClass;
  unit: IntervalUnit;
  most: number;
  sec: number;
}

export const CLASSES: readonly ClassInfo[] = [
  { id: 'seconds', unit: 's', most: 59, sec: 1 },
  { id: 'minutes', unit: 'm', most: 59, sec: 60 },
  { id: 'hours', unit: 'h', most: 24, sec: 3600 },
  { id: 'days', unit: 'D', most: 365, sec: 86_400 },
  { id: 'weeks', unit: 'W', most: 52, sec: 604_800 },
  { id: 'months', unit: 'M', most: 12, sec: 2_592_000 },
];

export function inSpans(spans: IntervalSpans | undefined, tf: string): boolean {
  const iv = readInterval(tf);
  if (!spans || !iv) return true;
  // 90 minutes count as hours and a half.
  const [unit, n] = iv.unit === 'm' && iv.n >= 60 ? (['h', iv.n / 60] as const) : ([iv.unit, iv.n] as const);
  const span = spans[CLASSES.find((c) => c.unit === unit)?.id ?? 'minutes'];
  return span === undefined || (span !== false && n >= span.from && n <= span.to);
}
