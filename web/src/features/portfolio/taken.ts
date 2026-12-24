import { decimal, nextSeq } from './model';
import type { Portfolio, Tx, TxType } from './types';

/** Entries that came from paper trading are named after what they are there: so one is known again, and can be put in only once, also by two devices. */
const PAPER = 'paper-';
export const paperId = (account: { id: string; resetAt: number; createdAt: number }, what: string): string => `${PAPER}${account.id}-${account.resetAt || account.createdAt}-${what}`;
const named = (x: Tx): boolean => x.id.startsWith(PAPER);

/** A dividend may be entered on its ex-date, on the day it is paid, or when the bank says so: as the server counts for its offers. */
const LATE_DAYS = 60;
const daysTo = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / 86_400_000;
const same = (a: string | undefined, b: string | undefined): boolean => Number(a ?? 0) === Number(b ?? 0);

export interface Sorted {
  /** What the portfolio does not have */
  fresh: Tx[];
  /** What it has already */
  known: Tx[];
  /** Dividends that are left out, as it has one of that stock and day with another amount */
  covered: Tx[];
}

/**
 * Which of the entries of a paper account a portfolio does not have. Each that is there stands for one: by its name; by
 * its moment, where it was taken over before entries had names, came by a file, or from a copy of the account, also when
 * its price was changed since; or by its day and its numbers, where it was entered by hand.
 */
export function sortOut(have: readonly Tx[], come: readonly Tx[]): Sorted {
  const left = new Set(have);
  const what = (x: Tx): string => `${x.type} ${x.symbol ?? ''}`;
  const alike = new Map<string, Tx[]>();
  for (const h of have) {
    const list = alike.get(what(h));
    if (list) list.push(h);
    else alike.set(what(h), [h]);
  }
  const open = new Set(come);
  const [known, covered] = [new Set<Tx>(), new Set<Tx>()];
  const pass = (is: (h: Tx, c: Tx) => boolean): void => {
    for (const c of Array.from(open)) {
      const h = alike.get(what(c))?.find((x) => left.has(x) && is(x, c));
      if (!h) continue;
      left.delete(h);
      open.delete(c);
      known.add(c);
    }
  };
  const numbers = (h: Tx, c: Tx): boolean => same(h.qty, c.qty) && same(h.price, c.price) && (c.type === 'dividend' || same(h.amount, c.amount));
  const ids = new Map(come.map((c) => [c.id, c]));
  for (const h of have) {
    const c = ids.get(h.id);
    if (!c) continue;
    left.delete(h);
    open.delete(c);
    known.add(c);
  }
  pass((h, c) => c.at !== undefined && h.at === c.at && numbers(h, c));
  pass((h, c) => c.at !== undefined && h.at === c.at && !named(h));
  pass((h, c) => c.type !== 'dividend' && h.date === c.date && numbers(h, c) && (h.at === undefined || c.at === undefined));
  pass((h, c) => c.type === 'dividend' && h.date === c.date && same(h.amount, c.amount));
  // The newest first: of two that are paid each month a late entry stands for the last one before it.
  const late = Array.from(open)
    .filter((c) => c.type === 'dividend')
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  for (const h of Array.from(left).sort((a, b) => (a.date < b.date ? 1 : -1))) {
    if (h.type !== 'dividend' || named(h)) continue;
    const c = late.find((x) => open.has(x) && x.symbol === h.symbol && daysTo(x.date, h.date) >= -1 && daysTo(x.date, h.date) <= LATE_DAYS);
    if (!c) continue;
    open.delete(c);
    (same(h.amount, c.amount) ? known : covered).add(c);
  }
  const of = (set: Set<Tx>): Tx[] => come.filter((c) => set.has(c));
  return { fresh: of(open), known: of(known), covered: of(covered) };
}

/** The entries with their places among those of the portfolio: behind them, but a dividend goes to who held before the trades of its day. */
export function placed(p: Pick<Portfolio, 'txs'>, list: readonly Tx[]): Tx[] {
  const from = nextSeq(p);
  return list.map((x) => ({ ...x, seq: Math.min(from + x.seq, ...(x.type === 'dividend' ? p.txs.filter((y) => y.date === x.date).map((y) => y.seq - 1) : [])) }));
}

const count = (list: readonly Tx[], ...types: TxType[]): number => list.filter((x) => types.includes(x.type)).length;
export const tally = (list: readonly Tx[]): { trades: number; dividends: number; deposits: number } => ({ trades: count(list, 'buy', 'sell', 'short', 'cover'), dividends: count(list, 'dividend'), deposits: count(list, 'deposit') });

/** A fee as it is entered, in the currency of the symbol: paper trading has it in that of the account. */
export const feeOf = (fee: number, rate: number | undefined): string => decimal(rate && rate > 0 ? fee / rate : fee);
