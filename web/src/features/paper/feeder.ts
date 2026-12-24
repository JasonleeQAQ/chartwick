import type { BarsQuery } from '../../net/api';
import type { BarsResponse } from '../../net/types';
import { intervalSeconds } from '../../core/time';
import { sizeOf } from './math';
import type { Feed } from './types';

/** Bars sent at once; the server takes 5,000 in a megabyte. */
const PART = 2000;

/**
 * Bars of a replay on their way to its account, in the order of time: the engine leaves out what is older than what it has
 * had, so those of a jump, which have to be fetched first, hold up the ones after them. One request at a time: at ten steps
 * a second they are sent together.
 */
export class ReplayFeeder {
  private waiting: Array<Feed | Promise<Feed[]>> = [];
  private sending: Promise<void> | null = null;
  /** Grows when the account starts over: what is on its way then is of another time */
  private epoch = 0;

  constructor(
    private readonly send: (f: Feed) => Promise<unknown>,
    private readonly failed: (err: unknown) => void,
  ) {}

  add(f: Feed): void {
    // Not past what is still being fetched
    const last = this.waiting.filter((w) => w instanceof Promise || w.symbol === f.symbol).at(-1);
    if (last && !(last instanceof Promise) && last.size === f.size) last.bars.push(...f.bars);
    else this.waiting.push({ ...f, bars: [...f.bars] });
    void this.flush();
  }

  /** Bars that are still being fetched; everything added after them waits. */
  later(list: Promise<Feed[]>): void {
    list.catch(() => undefined); // told when its turn comes
    this.waiting.push(list);
    void this.flush();
  }

  clear(): void {
    this.epoch++;
    this.waiting = [];
  }

  flush(): Promise<void> {
    this.sending ??= this.run().finally(() => {
      this.sending = null;
      if (this.waiting.length > 0) void this.flush();
    });
    return this.sending;
  }

  private async run(): Promise<void> {
    while (this.waiting.length > 0) {
      const { epoch } = this;
      const list = this.waiting;
      this.waiting = [];
      try {
        const [feeds, lost] = await gather(list);
        for (const f of feeds) {
          for (let i = 0; i < f.bars.length; i += PART) {
            if (epoch !== this.epoch) break;
            await this.send({ ...f, bars: f.bars.slice(i, i + PART) });
          }
        }
        if (lost) throw lost.err;
      } catch (err) {
        if (epoch === this.epoch) this.failed(err);
        return;
      }
    }
  }
}

/** One feed for each symbol where that is possible: two symbols at ten steps a second would else be twenty requests. Ends with the first that failed. */
async function gather(list: ReadonlyArray<Feed | Promise<Feed[]>>): Promise<[Feed[], { err: unknown } | null]> {
  const out: Feed[] = [];
  try {
    for (const x of list) {
      for (const f of x instanceof Promise ? await x : [x]) {
        const same = out.filter((o) => o.symbol === f.symbol).at(-1);
        if (same?.size === f.size) same.bars = same.bars.concat(f.bars);
        else out.push({ ...f });
      }
    }
  } catch (err) {
    return [out, { err }];
  }
  return [out, null];
}

const MOST_PAGES = 40;
const PAGE = 5000;

export interface Jumped extends Pick<BarsQuery, 'session' | 'adj'> {
  symbol: string;
  tf: string;
  /** Smaller bars, for what the jump cut; '' for none */
  fine: string;
  /** Whether the jump ended with one of its bars. A bar of another chart may go on after that. */
  lead: boolean;
}

/**
 * The bars a jump went over, from one time to another. Of a bar it began or ended inside only that part counts, in smaller
 * bars: the whole one would fill orders by prices that are still to come.
 */
export async function skipped(fetch: (symbol: string, tf: string, q: BarsQuery) => Promise<BarsResponse>, c: Jumped, from: number, to: number): Promise<Feed[]> {
  const { symbol, tf, fine, lead, session, adj } = c;
  const read = async (of: string, begin: number, end: number): Promise<Feed['bars']> => {
    const bars: Feed['bars'] = [];
    for (let i = 0, at = begin; i < MOST_PAGES && at < end; i++) {
      const r = await fetch(symbol, of, { from: at, to: end - 1, limit: PAGE, session, adj });
      const got = r.t.map((x, k) => ({ t: x, o: r.o[k], h: r.h[k], l: r.l[k], c: r.c[k] })).filter((b) => b.t >= at && b.t < end);
      bars.push(...got);
      if (got.length === 0 || !r.newer) break;
      at = got[got.length - 1].t + 1;
    }
    return bars;
  };
  const part = async (begin: number, end: number): Promise<Feed['bars']> => (fine && end > begin ? (await read(fine, begin, end)).filter((b) => b.t + intervalSeconds(fine) <= end) : []);
  const feed = (of: string, bars: Feed['bars'], end: number): Feed[] => (bars.length > 0 ? [{ symbol, size: sizeOf(bars, intervalSeconds(of), end), bars }] : []);

  const whole = await read(tf, from, to);
  const head = await part(from, whole[0]?.t ?? to);
  const last = whole.at(-1);
  let tail: Feed['bars'] = [];
  if (last && last.t + intervalSeconds(tf) > to) {
    tail = await part(last.t, to);
    if (tail.length > 0 || !lead) whole.pop();
  }
  return [...feed(fine, head, whole[0]?.t ?? last?.t ?? to), ...feed(tf, whole, last && tail.length > 0 ? last.t : to), ...feed(fine, tail, to)];
}
