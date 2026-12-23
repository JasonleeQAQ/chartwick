import { Emitter } from '../../core/events';

/** Rows chosen with Ctrl, Shift or by touch. A symbol is in a list once, so its name says which row. */
class Picked {
  readonly events = new Emitter<{ changed: void }>();
  private set = new Set<string>();
  /** Where a range begins */
  anchor: string | null = null;

  get size(): number {
    return this.set.size;
  }

  has = (symbol: string): boolean => this.set.has(symbol);
  list = (): string[] => Array.from(this.set);

  replace(symbols: Iterable<string>): void {
    const next = new Set(symbols);
    if (next.size === this.set.size && Array.from(next).every((s) => this.set.has(s))) return;
    this.set = next;
    this.events.emit('changed', undefined);
  }

  toggle(symbol: string): void {
    this.anchor = symbol;
    this.replace(this.set.has(symbol) ? this.list().filter((s) => s !== symbol) : [...this.set, symbol]);
  }

  clear(): void {
    this.anchor = null;
    this.replace([]);
  }
}

export const picked = new Picked();
