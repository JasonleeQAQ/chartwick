import { Emitter } from '../../core/events';
import { PARTS, type Financials, type Kinds, type Known, type MarketFacts } from '../../panels/details/api';
import { isBehind } from '../../panels/details/ratio';

/** What the table asks for, by symbol */
export type Want = 'stats' | 'rating' | 'market' | 'coin' | 'events' | 'financials' | 'news';

interface Entry {
  value: unknown;
  at: number;
  failed: boolean;
}

/** The server makes the first four of what it has; for the others it asks strict sources one after the other. */
const LANES: ReadonlyArray<{ kinds: ReadonlySet<Want>; most: number }> = [
  { kinds: new Set(['stats', 'rating', 'market', 'coin']), most: 3 },
  { kinds: new Set(['events', 'financials', 'news']), most: 1 },
];
const AGAIN_MS = 60_000;
/** Entries that are kept, about ten tables of the longest list that is read whole */
const MOST = 3000;

interface Job {
  kind: Want;
  symbol: string;
  arg: string;
}
const keyOf = (j: Job): string => [j.kind, j.symbol, j.arg].join('\n');

/** Whether the server has its filings in: a ratio, or why there is none */
const settled = (m: MarketFacts | null): boolean => m?.pe !== undefined || (m?.peWhy !== undefined && m.peWhy !== 'reading');

/** Reads what a table needs, the first of the wanted first, and little at a time. */
export class Feed {
  readonly events = new Emitter<{ changed: { symbol: string } }>();
  private readonly map = new Map<string, Entry>();
  private readonly busy = new Set<string>();
  private queue: Job[] = [];
  private wanted: readonly Job[] = [];
  /** The filings are in at the server: who has no ratio to earnings by then has none. */
  private filed = false;

  constructor(private readonly load: (kind: Want, symbol: string, arg: string) => Promise<unknown> = (kind, symbol, arg) => PARTS[kind].load(symbol, arg)) {}

  /** Undefined until it is known, null when the source refused and nothing is known from before. */
  get<K extends Want>(kind: K, symbol: string, arg = ''): Kinds[K] | null | undefined {
    return this.map.get(keyOf({ kind, symbol, arg }))?.value as Kinds[K] | null | undefined;
  }

  /** All that is wanted from now on, the most urgent first; what was wanted before is not asked for any more. */
  want(jobs: readonly Job[]): void {
    this.wanted = jobs;
    const seen = new Set<string>();
    this.queue = jobs.filter((j) => {
      const key = keyOf(j);
      if (seen.has(key) || this.busy.has(key) || !this.isOld(j)) return false;
      seen.add(key);
      return true;
    });
    this.run();
  }

  /** Still to come */
  get open(): number {
    return this.queue.length + this.busy.size;
  }

  /** Of how many symbols something that is wanted was refused the last time: it is missing, or from before. */
  get refused(): number {
    return new Set(this.wanted.filter((j) => this.map.get(keyOf(j))?.failed).map((j) => j.symbol)).size;
  }

  /** Everything is asked for again the next time it is wanted. */
  forget(): void {
    for (const e of this.map.values()) e.at = 0;
  }

  private isOld(j: Job): boolean {
    const e = this.map.get(keyOf(j));
    if (!e) return true;
    const age = j.kind === 'market' && this.filed ? 300_000 : (PARTS[j.kind].age as number | ((v: unknown) => number));
    return Date.now() - e.at > (e.failed ? AGAIN_MS : typeof age === 'number' ? age : age(e.value));
  }

  private run(): void {
    for (const lane of LANES) {
      let n = Array.from(this.busy).filter((k) => lane.kinds.has(k.split('\n')[0] as Want)).length;
      while (n < lane.most) {
        const i = this.queue.findIndex((j) => lane.kinds.has(j.kind));
        if (i < 0) break;
        const [job] = this.queue.splice(i, 1);
        n++;
        void this.ask(job);
      }
    }
  }

  private async ask(j: Job): Promise<void> {
    const key = keyOf(j);
    this.busy.add(key);
    const old = this.map.get(key);
    const e: Entry = { value: old?.value, at: 0, failed: false };
    try {
      e.value = await this.load(j.kind, j.symbol, j.arg);
    } catch {
      e.failed = true;
      e.value ??= null;
    }
    e.at = Date.now();
    if (j.kind === 'market' && !this.filed && settled(e.value as MarketFacts | null)) {
      this.filed = true;
      for (const [k, x] of this.map) if (k.startsWith('market\n')) x.at = 0;
    }
    const market = j.kind === 'financials' ? this.map.get(keyOf({ kind: 'market', symbol: j.symbol, arg: '' })) : undefined;
    if (market && isBehind(market.value as MarketFacts | null, (e.value as Known<Financials> | null)?.data)) market.at = 0;
    this.map.delete(key);
    this.map.set(key, e);
    for (const k of this.map.keys()) {
      if (this.map.size <= MOST) break;
      this.map.delete(k);
    }
    this.busy.delete(key);
    this.run();
    this.events.emit('changed', { symbol: j.symbol });
  }
}

export const feed = new Feed();
