import { prefs, store } from '../../core/store';

export const COINS = ['BTC', 'ETH'] as const;
export type CoinId = (typeof COINS)[number];

/** Bitcoin or ether against dollars, from any exchange; null for all else */
export function coinOf(symbol: string): CoinId | null {
  const m = /^(?:[A-Z0-9_]+:)?(BTC|ETH|XBT)(USD[TC]?|EUR)?(?:PERP|\.P)?$/i.exec(symbol);
  const code = m?.[1].toUpperCase();
  return code === 'XBT' || code === 'BTC' ? 'BTC' : code === 'ETH' ? 'ETH' : null;
}

const ON = 'options.deribit';

/** Whether Deribit may be asked. The owner decides; the server looks at the same setting and asks nothing without it. */
export const deribit = {
  on: (): boolean => prefs.get(ON, false),
  /** Resolves when the server knows. */
  async set(on: boolean): Promise<void> {
    prefs.set(ON, on || undefined);
    await store.saved();
  },
  changed: (fn: () => void): (() => void) => prefs.on(ON, fn),
};
