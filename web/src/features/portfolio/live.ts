import { byDay } from './model';
import type { Holding, Portfolio, Report, Tx } from './types';

/** What a quote says of a symbol now */
export interface Now {
  last: number;
  /** The close before, or what the source measures the day's change from */
  open: number;
}

export interface Row {
  h: Holding;
  /** Whether it is a price of now and no close */
  live: boolean;
  price: number | null;
  /** The following in the portfolio's currency. What a short position is worth is what buying it back costs, below zero. */
  value: number | null;
  day: number | null;
  /** Of what it was worth when the day began, with what was put in since */
  dayPart: number | null;
  /** What `dayPart` is a part of */
  dayBase: number;
  open: number | null;
  /** As a part of the cost */
  openPart: number | null;
  realised: number;
  income: number;
  total: number | null;
  /** Of everything that was ever put into it */
  totalPart: number | null;
  /** Part of all positions by their size and of the cash there is, so that all parts together are the whole on credit too */
  share: number | null;
}

export interface Totals {
  value: number;
  /** null while no price of now is there */
  day: number | null;
  dayPart: number | null;
  cost: number;
  open: number;
  realised: number;
  income: number;
  fees: number;
  /** Since the beginning: what there is more than what was paid in */
  gain: number;
  free: number;
  /** What short sales brought in and as much again, which stand beside them until they are bought back */
  aside: number;
  /** What the shares are parts of */
  whole: number;
  /** Holdings without a price, which are not in the sums */
  without: number;
}

const over = (a: number | null, b: number): number | null => (a === null || !(b > 0) ? null : a / b);

/** How many there were when the day began, in the shares of today, and what the trades of the day took and brought */
function dayOf(txs: readonly Tx[], h: Holding, today: string): { began: number; paid: number; got: number } {
  let [began, paid, got] = [0, 0, 0];
  for (const x of txs) {
    const q = Number(x.qty);
    if (x.type === 'split') {
      const [a, b] = (x.ratio ?? '1:1').split(':').map(Number);
      began *= a / b;
    } else if (x.type === (h.short ? 'short' : 'buy')) {
      if (x.date < today) began += q;
      else paid += q * Number(x.price);
    } else if (x.type === (h.short ? 'cover' : 'sell')) {
      const held = Number(h.qty) === 0 && x.date < today ? Math.min(q, began) : q;
      if (x.date < today) began = Math.max(0, began - held);
      else got += q * Number(x.price);
    }
  }
  return { began, paid, got };
}

/** The holdings with the prices of now. The report has the rates and what is done with. */
export function rowsOf(r: Report, p: Portfolio, now: (symbol: string) => Now | undefined, today: string): { rows: Row[]; totals: Totals } {
  const by = new Map<string, Tx[]>();
  for (const x of p.txs.slice().sort(byDay)) if (x.symbol) by.set(x.symbol, [...(by.get(x.symbol) ?? []), x]);
  let [value, day, began, without, aside, seen] = [r.value, 0, 0, 0, 0, false];
  const rows = r.holdings.map((h): Row => {
    const qty = Number(h.qty);
    const q = now(h.symbol);
    const each = h.rate === null ? null : h.point * h.rate;
    const price = q?.last ?? h.price;
    const worth = (at: number): number => qty * at * (each ?? 0);
    const was = h.value;
    let v = was;
    if (qty > 0 && price !== null && each !== null && was !== null) {
      v = h.short ? 2 * h.cost - worth(price) : worth(price);
      value += v - was;
    }
    if (qty > 0 && v === null) without++;
    const put = h.short && qty > 0 && v !== null ? 2 * h.cost : 0;
    aside += put;
    let [change, part]: Array<number | null> = [null, null];
    let base = 0;
    if (q && each !== null && was !== null) {
      const d = dayOf(by.get(h.symbol) ?? [], h, today);
      change = (h.short ? -1 : 1) * (qty * q.last - d.began * q.open + d.got - d.paid) * each;
      base = (d.began * q.open + d.paid) * each;
      part = over(change, base);
      seen = seen || qty > 0 || d.got > 0;
      day += change;
      began += base;
    }
    const open = qty > 0 && v !== null ? v - h.cost : null;
    const total = qty > 0 && v === null ? null : (open ?? 0) + h.realised + h.income - h.fees;
    return { h, live: q !== undefined && qty > 0, price: qty > 0 ? price : (q?.last ?? null), value: v === null ? null : v - put, day: change, dayPart: part, dayBase: base, open, openPart: over(open, h.cost), realised: h.realised, income: h.income, total, totalPart: over(total, h.in), share: null };
  });
  const held = rows.filter((x) => x.value !== null && Number(x.h.qty) > 0);
  const whole = held.reduce((n, x) => n + Math.abs(x.value as number), Math.max(0, r.free));
  for (const x of held) x.share = over(Math.abs(x.value as number), whole);
  const sum = (f: (x: Row) => number | null): number => rows.reduce((n, x) => n + (f(x) ?? 0), 0);
  return {
    rows,
    totals: { value, day: seen ? day : null, dayPart: seen ? over(day, value - day > 0 ? value - day : began) : null, cost: sum((x) => (Number(x.h.qty) > 0 ? x.h.cost : 0)), open: sum((x) => x.open), realised: sum((x) => x.realised), income: sum((x) => x.income), fees: r.fees + sum((x) => x.h.fees), gain: value - r.invested, free: r.free, aside, whole, without },
  };
}
