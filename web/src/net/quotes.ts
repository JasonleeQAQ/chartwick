import type { Unsub } from '../core/events';
import type { ExtQuote, QuoteItem } from './types';

type Listener = (items: QuoteItem[]) => void;

/** The price outside the regular hours, while those run. */
export const extOf = (q: QuoteItem | undefined): ExtQuote | undefined => (q?.ext && Date.now() < q.ext.until * 1000 ? q.ext : undefined);

/**
 * Latest quotes for the whole tab. Each consumer names the symbols it needs;
 * the socket is asked for the union once.
 */
export class QuoteHub {
  private last = new Map<string, QuoteItem>();
  private subs = new Map<number, { symbols: Set<string>; fn: Listener }>();
  private readonly hearers = new Set<Listener>();
  private seq = 0;
  private sent = '';
  private pending = false;
  private resting = false;
  /** Known from before a rest: to be shown, not to trade at */
  private readonly old = new Set<string>();

  constructor(private readonly subscribeUnion: (symbols: string[]) => void) {}

  get(symbol: string): QuoteItem | undefined {
    return this.last.get(symbol);
  }

  /** As `get`, but none when nobody follows the symbol: what is known then may be hours old. To trade at. */
  live(symbol: string): QuoteItem | undefined {
    if (this.old.has(symbol)) return undefined;
    for (const s of this.subs.values()) if (s.symbols.has(symbol)) return this.last.get(symbol);
    return undefined;
  }

  /** fn is called at once with what is known, then on every change. */
  subscribe(symbols: Iterable<string>, fn: Listener): Unsub {
    const id = ++this.seq;
    const wanted = new Set(symbols);
    this.subs.set(id, { symbols: wanted, fn });
    const known = Array.from(wanted, (s) => this.last.get(s)).filter((q) => q !== undefined);
    if (known.length > 0) fn(known);
    this.sync();
    return () => {
      if (this.subs.delete(id)) this.sync();
    };
  }

  /** fn is called with all that comes, but nothing is asked for on its behalf. */
  hear(fn: Listener): Unsub {
    this.hearers.add(fn);
    return () => void this.hearers.delete(fn);
  }

  receive(items: QuoteItem[]): void {
    for (const q of items) {
      this.last.set(q.symbol, q);
      if (!this.resting) this.old.delete(q.symbol);
    }
    for (const { symbols, fn } of Array.from(this.subs.values())) {
      const mine = items.filter((q) => symbols.has(q.symbol));
      if (mine.length > 0) fn(mine);
    }
    this.hearers.forEach((fn) => fn(items));
  }

  /** While it is on, nothing is asked for: nobody sees the page. */
  rest(on: boolean): void {
    if (on === this.resting) return;
    this.resting = on;
    if (on) for (const s of this.last.keys()) this.old.add(s);
    this.sync();
  }

  clear(): void {
    this.subs.clear();
    this.last.clear();
    this.sent = '';
  }

  /** Re-subscribing in the same turn (unsubscribe, subscribe) sends one message, or none. */
  private sync(): void {
    if (this.pending) return;
    this.pending = true;
    queueMicrotask(() => {
      this.pending = false;
      const union = new Set<string>();
      if (!this.resting) for (const s of this.subs.values()) for (const sym of s.symbols) union.add(sym);
      const list = Array.from(union);
      const key = list.slice().sort().join(',');
      if (key === this.sent) return;
      this.sent = key;
      this.subscribeUnion(list);
    });
  }
}
