import { Emitter } from '../../core/events';
import { getBars, getSymbolInfo } from '../../net/api';
import { book } from '../../panels/details/book';
import type { Prices, Source } from './model';

const HOUR = 3_600_000;
interface Entry {
  value: Prices | null | undefined;
  at: number;
  busy: boolean;
}

/** Closes by the week, not adjusted for dividends, of the companies on the page */
class PriceBook {
  readonly events = new Emitter<{ changed: { symbol: string } }>();
  private map = new Map<string, Entry>();

  get(symbol: string): Prices | null | undefined {
    const e = this.map.get(symbol);
    if (!e || (!e.busy && Date.now() - e.at > (e.value ? HOUR : 60_000))) void this.load(symbol);
    return e?.value;
  }
  forget(symbol: string): void {
    const e = this.map.get(symbol);
    if (e) e.at = 0;
  }
  private async load(symbol: string): Promise<void> {
    const e = this.map.get(symbol) ?? { value: undefined, at: 0, busy: false };
    e.busy = true;
    this.map.delete(symbol);
    this.map.set(symbol, e);
    for (const old of this.map.keys()) {
      if (this.map.size <= 30) break;
      this.map.delete(old);
    }
    try {
      const [info, bars] = await Promise.all([getSymbolInfo(symbol), getBars(symbol, '1W', { limit: 1500, adj: 'splits' })]);
      e.value = bars.t.length ? { currency: info.currency || 'USD', t: bars.t, c: bars.c } : null;
    } catch {
      e.value ??= null;
    }
    e.at = Date.now();
    e.busy = false;
    this.events.emit('changed', { symbol });
  }
}
export const priceBook = new PriceBook();

export const source: Source = {
  statements: (symbol, period) => book.get('statements', symbol, period),
  market: (symbol) => book.get('market', symbol),
  prices: (symbol) => priceBook.get(symbol),
};

/** Asks for everything of these companies anew. */
export function refresh(symbols: readonly string[]): void {
  symbols.forEach((s) => {
    book.forget(s);
    priceBook.forget(s);
  });
}

/** Runs when something of a company on the page is known, or was refused. */
export function onNews(fn: (symbol: string) => void): () => void {
  const off = [book.events.on('changed', (x) => ['statements', 'market', 'stats'].includes(x.kind) && fn(x.symbol)), priceBook.events.on('changed', (x) => fn(x.symbol))];
  return () => off.forEach((f) => f());
}
