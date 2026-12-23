import type { Unsub } from '../../core/events';
import { prefs } from '../../core/store';

/** Those whose state or central bank publishes a curve; the server has them in the same order. */
export const MARKETS = ['US', 'EA', 'DE', 'GB', 'JP', 'CA'] as const;
export type MarketCode = (typeof MARKETS)[number];
export const hasYields = (code: string): code is MarketCode => (MARKETS as readonly string[]).includes(code);

export interface YieldsView {
  country: MarketCode;
  /** The second one, '' for none */
  with: MarketCode | '';
}
const known = (x: unknown): MarketCode | undefined => MARKETS.find((m) => m === x);
export function readYields(raw: unknown): YieldsView {
  const o = (raw ?? {}) as Partial<Record<keyof YieldsView, unknown>>;
  const country = known(o.country) ?? 'US';
  const other = known(o.with) ?? '';
  return { country, with: other === country ? '' : other };
}

const KEY = 'yields.view';
export const yieldsOf = {
  get: (): YieldsView => readYields(prefs.get<unknown>(KEY, undefined)),
  set: (part: Partial<YieldsView>): void => prefs.set(KEY, readYields({ ...yieldsOf.get(), ...part })),
  on: (fn: () => void): Unsub => prefs.on(KEY, fn),
};
