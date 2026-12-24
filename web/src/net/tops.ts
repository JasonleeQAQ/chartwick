import type { Unsub } from '../core/events';
import type { WSTopMsg } from './types';
import type { ConnectionState } from './ws';

export interface Top {
  bid?: number;
  ask?: number;
}

/** Best bid and best ask of the symbols that some chart shows them of; one question to the server for all of them. */
export class TopHub {
  private readonly followers = new Map<string, Set<() => void>>();
  private readonly known = new Map<string, Top>();
  private asked = '';

  constructor(private readonly ask: (symbols: string[]) => void) {}

  get = (symbol: string): Top | undefined => this.known.get(symbol);

  /** `changed` is called with every new pair, and when there is none any more. */
  follow(symbol: string, changed: () => void): Unsub {
    const own = this.followers.get(symbol) ?? new Set();
    this.followers.set(symbol, own.add(changed));
    this.sync();
    return () => {
      own.delete(changed);
      if (own.size > 0 || this.followers.get(symbol) !== own) return;
      this.followers.delete(symbol);
      this.known.delete(symbol);
      this.sync();
    };
  }

  receive(m: WSTopMsg): void {
    if (!this.followers.has(m.symbol)) return;
    if (m.state) this.known.delete(m.symbol);
    else this.known.set(m.symbol, { bid: m.bid, ask: m.ask });
    this.tell(m.symbol);
  }

  /** Without a connection nobody knows what they are now. */
  status(s: ConnectionState): void {
    if (s === 'connected' || this.known.size === 0) return;
    const had = [...this.known.keys()];
    this.known.clear();
    had.forEach((x) => this.tell(x));
  }

  private tell(symbol: string): void {
    for (const f of [...(this.followers.get(symbol) ?? [])]) f();
  }

  private sync(): void {
    const all = [...this.followers.keys()].sort();
    const key = all.join('\n');
    if (key === this.asked) return;
    this.asked = key;
    this.ask(all);
  }
}
