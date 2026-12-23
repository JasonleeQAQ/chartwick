import { Emitter } from '../../core/events';
import { request } from '../../net/api';
import { deribit, type CoinId } from './coins';
import { greeksOf, type Greeks, type Kind, type Terms } from './model';


/** Prices are in the coin, volatility in percent, amounts in coins. */
export interface Quote {
  bid: number | null;
  ask: number | null;
  last: number | null;
  mark: number;
  iv: number;
  open: number;
  volume: number;
}
export interface Row {
  strike: number;
  call?: Quote;
  put?: Quote;
}
export interface Expiry {
  code: string;
  /** Seconds */
  at: number;
  forward: number;
  rows: Row[];
}
/** Reply of /api/options */
export interface ChainReply {
  state: 'ok' | 'off' | 'unavailable';
  next?: number;
  coin: CoinId;
  index: number;
  asOf: number;
  expiries: Expiry[];
}
/** Reply of /api/options/greeks: the exchange's own */
export interface TheirGreeks extends Greeks {
  name: string;
  asOf: number;
  forward: number;
  iv: number;
}

export const dayOf = (at: number): string => new Date(at * 1000).toISOString().slice(0, 10);
export const daysTo = (at: number, now: number): number => Math.max(0, (at - now) / 86_400);

/** The expiry closest to so many days away */
export const nearest = (list: readonly Expiry[], now: number, days: number): Expiry | undefined => [...list].sort((a, b) => Math.abs(daysTo(a.at, now) - days) - Math.abs(daysTo(b.at, now) - days))[0];

/** What the exchange works with: the forward of the expiry, and neither interest nor dividends */
export const termsOf = (e: Expiry, q: Quote, now: number): Terms => ({ spot: e.forward, years: Math.max(0, e.at - now) / (365 * 86_400), vol: q.iv / 100, rate: 0, paid: 0 });
export const greeksHere = (e: Expiry, row: Row, kind: Kind, now: number): Greeks | null => {
  const q = row[kind];
  return q ? greeksOf(kind, row.strike, termsOf(e, q, now)) : null;
};

/** Of the option that is out of the money: the one that is traded */
export const ivAt = (row: Row, forward: number): number | null => {
  const [first, second] = row.strike >= forward ? [row.call, row.put] : [row.put, row.call];
  const v = first?.iv ?? second?.iv;
  return v && v > 0 ? v : null;
};

/** The volatility at the forward, between the two strikes around it, in percent */
export function atMoney(e: Expiry): number | null {
  const list = e.rows.flatMap((r) => {
    const iv = ivAt(r, e.forward);
    return iv === null ? [] : [{ k: r.strike, iv }];
  });
  const i = list.findIndex((x) => x.k >= e.forward);
  if (i < 0 || list.length === 0) return list.at(-1)?.iv ?? null;
  if (i === 0) return list[0].iv;
  const [a, b] = [list[i - 1], list[i]];
  return a.iv + ((b.iv - a.iv) * (e.forward - a.k)) / (b.k - a.k);
}

/** Rows around the forward, `most` on each side */
export function nearMoney(e: Expiry, most: number): Row[] {
  const i = e.rows.findIndex((r) => r.strike >= e.forward);
  const middle = i < 0 ? e.rows.length : i;
  return e.rows.slice(Math.max(0, middle - most), middle + most);
}

export interface Totals {
  calls: number;
  puts: number;
  volume: number;
}
export const totals = (list: readonly Expiry[]): Totals => {
  const sum: Totals = { calls: 0, puts: 0, volume: 0 };
  for (const e of list) for (const r of e.rows) {
    sum.calls += r.call?.open ?? 0;
    sum.puts += r.put?.open ?? 0;
    sum.volume += (r.call?.volume ?? 0) + (r.put?.volume ?? 0);
  }
  return sum;
};

export const nameOf = (coin: CoinId, e: Expiry, strike: number, kind: Kind): string => `${coin}-${e.code}-${String(strike).replace('.', 'd')}-${kind === 'call' ? 'C' : 'P'}`;

/** The chains that were read, for the pages about options and for the details. */
class Chains {
  readonly events = new Emitter<{ changed: { coin: CoinId } }>();
  private readonly known = new Map<CoinId, ChainReply>();
  private readonly busy = new Map<CoinId, Promise<ChainReply | null>>();

  get(coin: CoinId): ChainReply | null {
    return deribit.on() ? (this.known.get(coin) ?? null) : null;
  }
  /** Null while the source is off: nothing is asked then. */
  load(coin: CoinId): Promise<ChainReply | null> {
    if (!deribit.on()) {
      this.known.clear();
      return Promise.resolve(null);
    }
    const running = this.busy.get(coin);
    if (running) return running;
    const p = request<ChainReply>(`/api/options?coin=${coin}`)
      .then((r) => {
        // Turned off, or turned on and not known to the server yet
        if (r.state === 'off') return null;
        this.known.set(coin, r);
        this.events.emit('changed', { coin });
        return r;
      })
      .finally(() => this.busy.delete(coin));
    this.busy.set(coin, p);
    return p;
  }
}
export const chains = new Chains();

export const theirGreeks = (name: string): Promise<TheirGreeks> => request(`/api/options/greeks?name=${encodeURIComponent(name)}`);

/** The figures of a chain for the details of a coin */
export interface Overview {
  asOf: number;
  near: Array<{ day: string; days: number; iv: number }>;
  calls: number;
  puts: number;
  volume: number;
}
export async function overview(coin: CoinId): Promise<Overview | null> {
  const r = await chains.load(coin);
  if (!r) throw new Error('not turned on yet');
  if (r.expiries.length === 0) {
    if (r.state === 'unavailable') throw new Error('unavailable');
    return null;
  }
  const near: Overview['near'] = [];
  for (const days of [7, 30, 90]) {
    const e = nearest(r.expiries, r.asOf, days);
    const iv = e && atMoney(e);
    if (iv && !near.some((x) => x.day === dayOf(e.at))) near.push({ day: dayOf(e.at), days: Math.round(daysTo(e.at, r.asOf)), iv });
  }
  return { asOf: r.asOf, near, ...totals(r.expiries) };
}
