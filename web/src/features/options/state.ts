import { Emitter } from '../../core/events';
import { isDate } from '../calendar/week';
import { COINS, type CoinId } from './coins';
import type { Leg } from './model';

export const VIEWS = ['chain', 'smile', 'payoff'] as const;
export type ViewId = (typeof VIEWS)[number];

/** Legs on paper of one symbol. Only typed premiums are kept: the others are made anew. */
export interface Draft {
  symbol: string;
  legs: Leg[];
  /** Units of a contract */
  size: number;
  /** In percent, set by the user; null for what is suggested */
  vol: number | null;
  rate: number | null;
  paid: number;
}

export interface Look {
  view: ViewId;
  coin: CoinId;
  units: 'usd' | 'coin';
  /** All strikes, not only those around the price */
  all: boolean;
  /** Which side a narrow screen shows */
  side: 'call' | 'put';
  draft: Draft;
}

export const MOST_LEGS = 8;
const KEY = 'chartwick.options';

const amount = (v: unknown, most = 1e9): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= most ? v : null);

function readLeg(raw: unknown): Leg[] {
  const o = (raw ?? {}) as Record<string, unknown>;
  const kind = (['call', 'put', 'asset'] as const).find((k) => k === o.kind);
  const [count, strike, premium] = [amount(o.count, 1e6), amount(o.strike), amount(o.premium)];
  if (!kind || !count || premium === null || (kind !== 'asset' && (!strike || typeof o.expiry !== 'string' || !isDate(o.expiry)))) return [];
  const from = (['typed', 'quote'] as const).find((f) => f === o.from) ?? 'estimate';
  return [{ kind, side: o.side === -1 ? -1 : 1, count, strike: kind === 'asset' ? 0 : (strike ?? 0), expiry: kind === 'asset' ? '' : String(o.expiry), premium, from }];
}

export const emptyDraft = (symbol = ''): Draft => ({ symbol, legs: [], size: 0, vol: null, rate: null, paid: 0 });

/** What the browser kept may be of another version, or of anybody. */
export function readLook(raw: unknown): Look {
  const o = (raw ?? {}) as Record<string, unknown>;
  const d = (o.draft ?? {}) as Record<string, unknown>;
  return {
    view: VIEWS.find((v) => v === o.view) ?? 'chain',
    coin: COINS.find((c) => c === o.coin) ?? 'BTC',
    units: o.units === 'coin' ? 'coin' : 'usd',
    all: o.all === true,
    side: o.side === 'put' ? 'put' : 'call',
    draft: {
      symbol: typeof d.symbol === 'string' ? d.symbol.slice(0, 200) : '',
      legs: Array.isArray(d.legs) ? d.legs.slice(0, MOST_LEGS).flatMap(readLeg) : [],
      size: amount(d.size, 1e6) ?? 0,
      vol: amount(d.vol, 1000),
      rate: amount(d.rate, 100),
      paid: amount(d.paid, 100) ?? 0,
    },
  };
}

function stored(): unknown {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    return null;
  }
}

/** How this device showed the options last, and the legs that were being tried */
class Looks {
  readonly events = new Emitter<{ changed: { legs: boolean } }>();
  private now: Look | null = null;

  get(): Look {
    return (this.now ??= readLook(stored()));
  }
  set(patch: Partial<Look>): void {
    this.now = { ...this.get(), ...patch };
    try {
      localStorage.setItem(KEY, JSON.stringify(this.now));
    } catch {
      // Without storage it is known until the page is closed.
    }
    this.events.emit('changed', { legs: patch.draft !== undefined });
  }
  draft(patch: Partial<Draft>): void {
    this.set({ draft: { ...this.get().draft, ...patch } });
  }
}
export const look = new Looks();
