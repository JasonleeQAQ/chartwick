import { quotes } from '../../net/market';
import type { QuoteItem } from '../../net/types';

/** A tab may ask for 200 symbols; the visible rows take part of them. */
const AT_ONCE = 40;
const WAIT_MS = 2500;

/**
 * The quotes of a whole list, which may be longer than what is on screen: asked for in parts,
 * each until all are there or for a short time. Gives a function that knows them.
 * `again`: also those known already, which may be old.
 */
export async function quotesOf(symbols: readonly string[], again = false): Promise<(symbol: string) => QuoteItem | undefined> {
  const missing = again ? symbols : symbols.filter((s) => !quotes.get(s));
  for (let i = 0; i < missing.length; i += AT_ONCE) {
    const part = missing.slice(i, i + AT_ONCE);
    await new Promise<void>((done) => {
      const timer = window.setTimeout(() => finish(), WAIT_MS);
      const open = new Set(part);
      // What is known already comes at once and does not count.
      let asked = false;
      const stop = quotes.subscribe(part, (items) => {
        if (!asked) return;
        for (const q of items) open.delete(q.symbol);
        if (open.size === 0) finish();
      });
      asked = true;
      function finish(): void {
        window.clearTimeout(timer);
        stop();
        done();
      }
    });
  }
  return (s) => quotes.get(s);
}
