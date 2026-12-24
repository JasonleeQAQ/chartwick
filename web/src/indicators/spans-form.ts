import type { IndicatorInstance, IntervalSpans } from '../chart/state';
import { readInterval } from '../core/time';
import type { OptionSpec, Values } from '../ui/options';
import { CLASSES } from './spans';

// The spans as the settings show them, apart from spans.ts, which is loaded before the first picture.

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
