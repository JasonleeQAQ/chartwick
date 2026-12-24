import { Emitter } from '../../core/events';
import { debounce } from '../../core/scheduler';
import { getSymbolInfos } from '../../net/api';
import type { SymbolInfo } from '../../net/types';

/** A request may ask for 200 symbols; names may be long formulas. */
const AT_ONCE = 100;
const REST_MS = 60;
const AGAIN_MS = 30_000;

/** What the server knows of symbols without asking a source: name, exchange, hours, delay. */
class Facts {
  readonly events = new Emitter<{ changed: void }>();
  private map = new Map<string, SymbolInfo | null>();
  private wanted = new Set<string>();
  private busy = false;
  private readonly later = debounce(() => void this.ask(), REST_MS);

  /** Undefined until it is known; null for what is no symbol. */
  get(symbol: string): SymbolInfo | null | undefined {
    const f = this.map.get(symbol);
    if (f === undefined && !this.wanted.has(symbol)) {
      this.wanted.add(symbol);
      this.later();
    }
    return f;
  }

  /** What is known of it now; asks nobody. */
  known = (symbol: string): SymbolInfo | null | undefined => this.map.get(symbol);

  /** Waits until all of them are known; throws when the server does not answer. */
  async of(symbols: readonly string[]): Promise<Array<SymbolInfo | null>> {
    const missing = symbols.filter((s) => this.map.get(s) === undefined);
    for (let i = 0; i < missing.length; i += AT_ONCE) await this.load(missing.slice(i, i + AT_ONCE));
    return symbols.map((s) => this.map.get(s) ?? null);
  }

  private async load(part: string[]): Promise<void> {
    const got = await getSymbolInfos(part);
    part.forEach((s, i) => this.map.set(s, got[i] ?? null));
  }

  private async ask(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.wanted.size > 0) {
        const part = Array.from(this.wanted).slice(0, AT_ONCE);
        await this.load(part);
        for (const s of part) this.wanted.delete(s);
        this.events.emit('changed', undefined);
      }
    } catch {
      // Rows go without until the next try.
      window.setTimeout(() => this.later(), AGAIN_MS);
    } finally {
      this.busy = false;
    }
  }
}

export const facts = new Facts();
