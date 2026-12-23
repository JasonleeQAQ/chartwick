import { debounce } from '../../core/scheduler';
import { quotes } from '../../net/market';
import type { QuoteItem } from '../../net/types';

/** A tab may ask for 200 symbols and all tabs together for 300 (server/internal/hub). */
const MOST = 140;
/** Of a list this short every symbol is asked for at once: its prices are there before one scrolls to them. */
const SHORT = 100;
/** Every change of what is asked for makes the server subscribe anew at the source, so not while scrolling. */
const REST_MS = 250;
/** Without any quote after this time a symbol is marked as having none. */
const PATIENCE_MS = 8000;

/** Quotes of a short list, or of the rows on screen and those that were there lately. */
export class LiveQuotes {
  private wanted = new Map<string, number>();
  private off = (): void => undefined;
  private timer = 0;
  private readonly later = debounce((symbols: readonly string[]) => this.ask(symbols), REST_MS);

  constructor(
    private readonly onQuotes: (items: QuoteItem[]) => void,
    private readonly onLate: () => void,
  ) {}

  /** `list`: all symbols of the list the visible ones are from */
  see(visible: readonly string[], list: readonly string[]): void {
    const symbols = list.length > 0 && list.length <= SHORT ? list : visible;
    if (this.wanted.size === 0) this.ask(symbols);
    else this.later(symbols);
  }

  /** Asked for long enough to say that there is none. */
  isLate = (symbol: string): boolean => {
    const since = this.wanted.get(symbol);
    return since !== undefined && Date.now() - since >= PATIENCE_MS - 50;
  };

  stop(): void {
    this.later.cancel();
    window.clearTimeout(this.timer);
    this.off();
    this.off = () => undefined;
    this.wanted.clear();
  }

  private ask(symbols: readonly string[]): void {
    const fresh = symbols.filter((s) => !this.wanted.has(s));
    if (fresh.length === 0) return;
    for (const s of fresh) this.wanted.set(s, Date.now());
    const now = new Set(symbols);
    for (const s of this.wanted.keys()) {
      if (this.wanted.size <= MOST) break;
      if (!now.has(s)) this.wanted.delete(s);
    }
    const { off } = this;
    this.off = quotes.subscribe(this.wanted.keys(), this.onQuotes);
    off();
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(this.onLate, PATIENCE_MS);
  }
}
