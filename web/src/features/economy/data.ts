import { Emitter } from '../../core/events';
import { isAbort, request } from '../../net/api';
import { Figures, type CountryReply, type Indicator, type IndicatorReply } from './model';

/** What was read of an indicator or a country, and what went wrong */
export interface Got<T> {
  value?: T;
  /** The server does not answer, or refuses */
  error?: string;
  /** On its way for the first time */
  waits: boolean;
}

interface Kept<T> extends Got<T> {
  /** When it may be asked for again, in ms */
  due: number;
  asking: boolean;
  timer?: number;
}

/** Of so many indicators and countries the tables are kept; one of 200 countries by the month is large. */
const MOST = 8;
const HALF_HOUR = 1_800_000;

/** Answers of the server by their address, read when somebody looks and again after a while */
class Shelf<T> {
  private readonly kept = new Map<string, Kept<T>>();

  constructor(
    private readonly path: (key: string) => string,
    /** What is kept of an answer, and in how many ms to ask again */
    private readonly read: (r: never) => { value?: T; again: number },
  ) {}

  get(key: string): Got<T> {
    const now = Date.now();
    const had = this.kept.get(key);
    const own: Kept<T> = had ?? { waits: true, due: 0, asking: false };
    // The one that was looked at last goes last.
    this.kept.delete(key);
    this.kept.set(key, own);
    if (this.kept.size > MOST) this.kept.delete(this.kept.keys().next().value as string);
    if (!own.asking && now >= own.due) void this.ask(key, own);
    return own;
  }

  /** Everything is asked for again when it is looked at. */
  forget(): void {
    for (const x of this.kept.values()) x.due = 0;
  }

  private async ask(key: string, own: Kept<T>): Promise<void> {
    own.asking = true;
    try {
      const { value, again } = this.read((await request(this.path(key))) as never);
      if (value !== undefined) own.value = value;
      own.waits = own.value === undefined;
      own.error = undefined;
      own.due = Date.now() + again;
    } catch (err) {
      own.waits = false;
      own.error = isAbort(err) ? '' : (err as Error).message;
      own.due = Date.now() + 60_000;
    }
    own.asking = false;
    news.emit('changed', undefined);
    // The timer decides, not the clock alone: a device may set its clock back meanwhile.
    window.clearTimeout(own.timer);
    own.timer = window.setTimeout(() => {
      own.due = 0;
      news.emit('due', undefined);
    }, Math.max(500, own.due - Date.now()));
  }
}

/** 'changed' when an answer has come, 'due' when one may be asked for again */
export const news = new Emitter<{ changed: undefined; due: undefined }>();

const untilNext = (next = 0): number => Math.max(15_000, Math.min(HALF_HOUR, next * 1000 - Date.now() + 1000));

export const indicators = new Shelf<Figures>(
  (id) => `/api/economy/indicator?id=${encodeURIComponent(id)}`,
  (r: IndicatorReply) => {
    const some = Object.keys(r.areas ?? {}).length > 0;
    if (r.more && !some) return { again: 3_000 };
    return { value: new Figures({ ...r, areas: r.areas ?? {} }), again: r.more ? 5_000 : r.state === 'unavailable' ? untilNext(r.next) : HALF_HOUR };
  },
);
export const countries = new Shelf<CountryReply>(
  (code) => `/api/economy/country?code=${encodeURIComponent(code)}`,
  (r: CountryReply) => ({ value: r, again: r.left ? 3_000 : HALF_HOUR }),
);

let list: Promise<Indicator[]> | null = null;
/** All indicators there are. It asks no office, so it is read once. */
export function askList(): Promise<Indicator[]> {
  list ??= request<{ indicators: Indicator[] }>('/api/economy').then((r) => r.indicators);
  list.catch(() => (list = null));
  return list;
}
