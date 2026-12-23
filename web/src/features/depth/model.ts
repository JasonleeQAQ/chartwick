import { clean } from '../paper/math';
import type { PaperOrder, Side } from '../paper/types';
import type { WSDepthMsg } from '../../net/types';

/** An order book by row: row n stands for the price n × step. */
export interface Book {
  step: number;
  bid?: number;
  ask?: number;
  bids: Map<number, number>;
  asks: Map<number, number>;
  /** First and last row the exchange tells everything of */
  low: number;
  high: number;
}

export const rowOf = (price: number, step: number): number => Math.round(price / step);

export function bookOf(m: WSDepthMsg): Book | null {
  const { step } = m;
  if (m.state || !step) return null;
  const side = (list: WSDepthMsg['bids']): Map<number, number> => new Map((list ?? []).map(([p, q]) => [rowOf(p, step), q]));
  return {
    step,
    bid: m.bid,
    ask: m.ask,
    bids: side(m.bids),
    asks: side(m.asks),
    low: m.low ? rowOf(m.low, step) : -Infinity,
    high: m.high ? rowOf(m.high, step) : Infinity,
  };
}

/** Heights of a row to choose from: 1, 2, 5, 10… ticks, up to a hundredth of the price. */
export function stepsOf(tick: number, price: number): number[] {
  const out: number[] = [];
  for (let k = 1; out.length < 24; k *= 10) {
    for (const n of [1, 2, 5]) {
      const step = clean(n * k * tick, 12);
      if (out.length > 0 && step > price / 100) return out;
      out.push(step);
    }
  }
  return out;
}

/** Near the price there are orders at every tick, and thousands of ticks: rows of about 0.002 % show some of both. */
export const usualStep = (tick: number, price: number): number => {
  const all = stepsOf(tick, price);
  return all.find((s) => s >= price * 2e-5) ?? all[all.length - 1];
};

/** The row between the best bid and the best ask, or that of the last price. */
export function middleOf(b: Book | null, last: number | undefined, step: number): number | null {
  if (b?.bid && b.ask) return Math.round((b.bid + b.ask) / 2 / step);
  const p = b?.bid ?? b?.ask ?? last;
  return p ? rowOf(p, step) : null;
}

/** The row a price is shown in: a bid with those below it, an ask with those above, as the server puts them together. */
export const bucketOf = (price: number, side: Side, step: number): number => (side === 'buy' ? Math.floor(price / step + 1e-6) : Math.ceil(price / step - 1e-6));

/** The chart to trade on: none while it goes to another symbol and the rows still have the prices of the last. */
export const tradable = <C extends { symbol: string }>(chart: C | null, shown: string): C | null => (chart?.symbol === shown ? chart : null);

/** What an order waits for: the stop until it is met, then the limit. */
export const priceOf = (o: PaperOrder): number | undefined => (o.type === 'limit' || o.triggered ? o.limit : o.stop);

/** The user's waiting orders by row, buys and sells apart. */
export function ordersByRow(orders: readonly PaperOrder[], symbol: string, step: number): Record<Side, Map<number, PaperOrder[]>> {
  const out: Record<Side, Map<number, PaperOrder[]>> = { buy: new Map(), sell: new Map() };
  for (const o of orders) {
    const price = o.symbol === symbol ? priceOf(o) : undefined;
    if (!price) continue;
    const row = bucketOf(price, o.side, step);
    const list = out[o.side].get(row);
    if (list) list.push(o);
    else out[o.side].set(row, [o]);
  }
  return out;
}

/** 0.0214, 1.52, 834, 12.4K */
export function sizeText(q: number): string {
  if (q >= 1e9) return `${short(q / 1e9)}B`;
  if (q >= 1e6) return `${short(q / 1e6)}M`;
  if (q >= 1e4) return `${short(q / 1e3)}K`;
  if (q >= 1000) return String(Math.round(q));
  return q >= 0.0001 ? short(q) : '<.0001';
}
const short = (v: number): string => String(Number(v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : v >= 1 ? 2 : 4)));
