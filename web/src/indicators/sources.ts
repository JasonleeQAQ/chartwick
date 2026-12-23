import type { IndicatorInstance } from '../chart/state';
import type { InputSpec, SourceRef } from '../net/types';

/** An input that is a place on the chart */
export const isPoint = (s: InputSpec): boolean => s.type === 'time' || s.type === 'price';

/** `on` of the main series: the source inputs keep their prices */
export const ON_MAIN = 'main';

const SYMBOL = 'symbol:';
/** Key of a source that is another symbol; its plots are PRICES, in this order. */
export const symbolKey = (symbol: string): string => SYMBOL + symbol;
export const symbolOf = (key: string): string | null => (key.startsWith(SYMBOL) ? key.slice(SYMBOL.length) : null);
export const PRICES = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'] as const;

/** The server reads another symbol as it does for any script. */
const symbolScript = (symbol: string): string =>
  [
    '//@version=6',
    'indicator("Symbol")',
    `s = "${symbol.replace(/["\\\r\n]/g, '')}"`,
    `[${PRICES.map((_, i) => `p${i}`).join(', ')}] = request.security(s, timeframe.period, [${PRICES.join(', ')}])`,
    ...PRICES.map((p, i) => `plot(p${i}, "${p}")`),
    '',
  ].join('\n');

/** Keys of the indicators that take values, also by way of others, from any of `keys`. */
export function dependents(list: readonly IndicatorInstance[], keys: readonly string[]): string[] {
  const from = new Set(keys);
  const out: string[] = [];
  for (let grew = true; grew; ) {
    grew = false;
    for (const i of list) {
      if (from.has(i.key) || !Object.values(i.sources ?? {}).some((s) => from.has(s.key))) continue;
      from.add(i.key);
      out.push(i.key);
      grew = true;
    }
  }
  return out;
}

/** The list with another key for one indicator, also where others take values from it. */
export const renamed = (list: readonly IndicatorInstance[], from: string, to: string): IndicatorInstance[] =>
  list.map((i) => ({
    ...i,
    key: i.key === from ? to : i.key,
    ...(i.sources && { sources: Object.fromEntries(Object.entries(i.sources).map(([input, s]) => [input, s.key === from ? { ...s, key: to } : s])) }),
  }));

export const withoutKeys = (list: readonly IndicatorInstance[], keys: readonly string[]): IndicatorInstance[] => list.filter((i) => !keys.includes(i.key));

export interface Computed {
  inst: IndicatorInstance;
  /** Unsaved text in place of an id */
  source?: string;
}

/**
 * What the server needs to work out the indicators this one is based on.
 * A source that is gone, or leads back to the indicator, is left out: the input has its default then.
 */
export function sourceRefs(inst: IndicatorInstance, find: (key: string) => Computed | undefined, above: readonly string[] = []): Record<string, SourceRef> | undefined {
  const path = [...above, inst.key];
  const out: Record<string, SourceRef> = {};
  for (const [input, s] of Object.entries(inst.sources ?? {})) {
    const symbol = symbolOf(s.key);
    if (symbol !== null) {
      out[input] = { source: symbolScript(symbol), plot: s.plot };
      continue;
    }
    const e = find(s.key);
    if (!e || path.includes(s.key)) continue;
    out[input] = {
      ...(e.source ? { source: e.source } : { id: e.inst.id }),
      inputs: e.inst.inputs,
      sources: sourceRefs(e.inst, find, path),
      calcTf: e.inst.calcTf,
      waitClose: e.inst.waitClose,
      plot: s.plot,
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Would `key` be fed by itself if it took values from `from`? */
export const makesLoop = (list: readonly IndicatorInstance[], key: string, from: string): boolean => from === key || dependents(list, [key]).includes(from);
