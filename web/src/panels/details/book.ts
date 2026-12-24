import { Emitter } from '../../core/events';
import { PARTS, type Known, type Kinds, type Financials, type MarketFacts } from './api';
import { isBehind } from './ratio';

interface Entry {
  value: unknown;
  /** Its JSON without the time it was made, to tell whether it is news */
  text: string;
  at: number;
  /** When it was asked for */
  asked: number;
  failed: boolean;
  busy: boolean;
}

/** Symbols and intervals that are kept; a list is walked through with the arrow keys. */
const MOST = 200;
const AGAIN_MS = 60_000;

const plain = (v: unknown): string => JSON.stringify(v, (k, x: unknown) => (k === 'asOf' ? undefined : x));

/** What the server has said of symbols, for every place that shows it. */
class Book {
  /** The symbol of which something is new */
  readonly events = new Emitter<{ changed: { symbol: string; kind: keyof Kinds } }>();
  private map = new Map<string, Entry>();

  /** Asks when it is not known. Undefined until the answer, null when there was none. */
  get<K extends keyof Kinds>(kind: K, symbol: string, arg = ''): Kinds[K] | null | undefined {
    const key = [kind, symbol, arg].join('\n');
    const e = this.map.get(key);
    const { age } = PARTS[kind];
    const most = (x: Entry): number => (x.failed ? AGAIN_MS : typeof age === 'number' ? age : age(x.value as Kinds[K]));
    if (!e || (!e.busy && Date.now() - e.at > most(e))) void this.load(kind, symbol, arg, key);
    return e?.value as Kinds[K] | null | undefined;
  }

  /** The same without asking. */
  known<K extends keyof Kinds>(kind: K, symbol: string): Kinds[K] | null | undefined {
    return this.map.get([kind, symbol, ''].join('\n'))?.value as Kinds[K] | null | undefined;
  }

  /** The price has shown that the figures are behind: asks again, twice a minute at most. */
  outdated(symbol: string): void {
    const key = ['stats', symbol, ''].join('\n');
    const e = this.map.get(key);
    if (e && !e.busy && !e.failed && Date.now() - e.at > 30_000) void this.load('stats', symbol, '', key);
  }

  /** Asks for everything of a symbol anew. */
  forget(symbol: string): void {
    for (const [key, e] of this.map) if (key.split('\n')[1] === symbol) e.at = 0;
    this.events.emit('changed', { symbol, kind: 'stats' });
  }

  private async load(kind: keyof Kinds, symbol: string, arg: string, key: string): Promise<void> {
    const e = this.map.get(key) ?? { value: undefined, text: '', at: 0, asked: 0, failed: false, busy: false };
    e.busy = true;
    e.asked = Date.now();
    this.map.delete(key);
    this.map.set(key, e);
    for (const old of this.map.keys()) {
      if (this.map.size <= MOST) break;
      this.map.delete(old);
    }
    const before = [e.text, e.failed].join();
    try {
      e.value = await PARTS[kind].load(symbol, arg);
      e.text = plain(e.value);
      e.failed = false;
    } catch {
      // What was known stays; the next try is a minute away.
      e.failed = true;
      e.value ??= null;
    }
    e.at = Date.now();
    e.busy = false;
    if ([e.text, e.failed].join() !== before) this.events.emit('changed', { symbol, kind });
    if (kind === 'financials' || kind === 'market') this.agree(symbol);
  }

  /** The server takes a newer quarter for the ratio from the filings once they are read: both blocks tell of the same. */
  private agree(symbol: string): void {
    const [m, f] = ['market', 'financials'].map((kind) => this.map.get([kind, symbol, ''].join('\n')));
    if (!m || !f || m.busy || f.busy || m.failed || m.asked > f.at) return;
    if (isBehind(m.value as MarketFacts, (f.value as Known<Financials> | null)?.data)) void this.load('market', symbol, '', ['market', symbol, ''].join('\n'));
  }
}

export const book = new Book();
