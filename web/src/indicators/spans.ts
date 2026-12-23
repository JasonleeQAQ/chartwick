import type { IndicatorInstance, IntervalClass, IntervalSpans } from '../chart/state';
import { readInterval, type IntervalUnit } from '../core/time';
import type { OptionSpec, Values } from '../ui/options';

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

/** The limits set from the menu ("1h and higher"), class by class. */
function fromLimits(lim: IndicatorInstance['intervals']): IntervalSpans | undefined {
  if (!lim) return undefined;
  const sec = (tf: string | undefined, or: number): number => {
    const iv = tf ? readInterval(tf) : null;
    return iv ? iv.n * (CLASSES.find((c) => c.unit === iv.unit)?.sec ?? 60) : or;
  };
  const [lo, hi] = [sec(lim.from, 0), sec(lim.to, Infinity)];
  const out: IntervalSpans = {};
  for (const c of CLASSES) {
    const from = Math.max(1, Math.ceil(lo / c.sec));
    const to = Math.min(c.most, Math.floor(hi / c.sec));
    if (from > to) out[c.id] = false;
    else if (from > 1 || to < c.most) out[c.id] = { from, to };
  }
  return out;
}

export const spanSpecs = (): OptionSpec[] =>
  CLASSES.flatMap((c): OptionSpec[] => {
    const off = (v: Values): boolean => (v.spans as Record<string, { on: boolean }>)[c.id].on === false;
    return [
      { key: `spans.${c.id}.on`, label: `ind.class.${c.id}`, kind: 'bool' },
      { key: `spans.${c.id}.from`, label: 'ind.span.from', kind: 'int', min: 1, max: c.most, inline: true, disabled: off },
      { key: `spans.${c.id}.to`, label: 'ind.span.to', kind: 'int', min: 1, max: c.most, inline: true, disabled: off },
    ];
  });

export function spanValues(i: Pick<IndicatorInstance, 'intervals' | 'spans'>): Values {
  const spans = i.spans ?? fromLimits(i.intervals) ?? {};
  return Object.fromEntries(
    CLASSES.map((c) => {
      const s = spans[c.id];
      return [c.id, { on: s !== false, from: (s && s.from) || 1, to: (s && s.to) || c.most }];
    }),
  );
}

export function readSpans(v: Values): IntervalSpans | undefined {
  const out: IntervalSpans = {};
  for (const c of CLASSES) {
    const s = v[c.id] as { on: boolean; from: number; to: number };
    const [from, to] = [Math.min(s.from, s.to), Math.max(s.from, s.to)];
    if (!s.on) out[c.id] = false;
    else if (from > 1 || to < c.most) out[c.id] = { from, to };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
