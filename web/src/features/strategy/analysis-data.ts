import { wallClock } from '../../core/time';
import { niceTicks } from './format';
import type { Trade } from './trades';

const sum = (list: readonly Trade[], of: (x: Trade) => number | null): number => list.reduce((n, x) => n + (of(x) ?? 0), 0);

export interface Slice {
  /** '' for all trades, else long, short or the name of a signal */
  name: string;
  trades: number;
  wins: number;
  profit: number;
  /** 0 or below */
  loss: number;
  /** 0 or below: it is in the profits and losses already */
  fee: number;
  net: number;
}

const MOST_SIGNALS = 12;

function slice(name: string, list: readonly Trade[]): Slice {
  const wins = list.filter((x) => (x.pnl ?? 0) > 0);
  const profit = sum(wins, (x) => x.pnl);
  const net = sum(list, (x) => x.pnl);
  return { name, trades: list.length, wins: wins.length, profit, loss: net - profit, fee: -sum(list, (x) => x.fee), net };
}

/** Where the net profit comes from; signals beyond the twelve that weigh most become one ('…'). */
export function breakdown(list: readonly Trade[], by: 'total' | 'side' | 'signal'): Slice[] {
  if (by === 'total') return [slice('', list)];
  if (by === 'side') return [slice('long', list.filter((x) => x.side > 0)), slice('short', list.filter((x) => x.side < 0))];
  const groups = new Map<string, Trade[]>();
  for (const x of list) {
    const g = groups.get(x.entrySignal);
    if (g) g.push(x);
    else groups.set(x.entrySignal, [x]);
  }
  const all = Array.from(groups, ([name, trades]) => ({ s: slice(name, trades), trades })).sort((a, b) => Math.abs(b.s.net) - Math.abs(a.s.net));
  if (all.length <= MOST_SIGNALS) return all.map((g) => g.s);
  return [...all.slice(0, MOST_SIGNALS - 1).map((g) => g.s), slice('…', all.slice(MOST_SIGNALS - 1).flatMap((g) => g.trades))];
}

export interface Bin {
  from: number;
  to: number;
  count: number;
}

/** How many trades returned how much, in round steps of percent with an edge at zero. */
export function histogram(values: readonly number[], most = 24): Bin[] {
  if (values.length === 0) return [];
  const lo = Math.min(0, values.reduce((a, b) => Math.min(a, b), Infinity));
  const hi = Math.max(0, values.reduce((a, b) => Math.max(a, b), -Infinity));
  if (hi === lo) return [{ from: 0, to: 0, count: values.length }];
  const ticks = niceTicks(lo, hi, most);
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : hi - lo;
  const first = Math.floor(lo / step + 1e-9);
  const last = Math.max(first + 1, Math.ceil(hi / step - 1e-9));
  const bins = Array.from({ length: last - first }, (_, i) => ({ from: round((first + i) * step), to: round((first + i + 1) * step), count: 0 }));
  for (const v of values) bins[Math.max(0, Math.min(bins.length - 1, Math.floor(v / step + 1e-9) - first))].count++;
  return bins;
}
const round = (v: number): number => Number(v.toPrecision(10));

export interface Streak {
  win: boolean;
  count: number;
  pnl: number;
  from: number;
  to: number;
}

/** Runs of winning and of losing trades in their order; a trade that ends even breaks a run. */
export function streaks(list: readonly Trade[]): Streak[] {
  const out: Streak[] = [];
  let run: Streak | null = null;
  for (const x of list) {
    const pnl = x.pnl ?? 0;
    if (pnl === 0) {
      run = null;
      continue;
    }
    if (!run || run.win !== pnl > 0) out.push((run = { win: pnl > 0, count: 0, pnl: 0, from: x.entryT, to: x.exitT }));
    run.count++;
    run.pnl += pnl;
    run.to = x.exitT;
  }
  return out;
}

export interface Slot {
  /** Hour 0–23, weekday 0 (Monday) – 6, month 0–11 */
  at: number;
  wins: number;
  losses: number;
  pnl: number;
}

const SLOTS = { hour: 24, weekday: 7, month: 12 } as const;

/** Trades by the time of their entry, in the exchange's zone. */
export function byTime(list: readonly Trade[], unit: keyof typeof SLOTS, zone: string): Slot[] {
  const out = Array.from({ length: SLOTS[unit] }, (_, at) => ({ at, wins: 0, losses: 0, pnl: 0 }));
  for (const x of list) {
    const d = wallClock(x.entryT, zone);
    const s = out[unit === 'hour' ? d.getUTCHours() : unit === 'weekday' ? (d.getUTCDay() + 6) % 7 : d.getUTCMonth()];
    const pnl = x.pnl ?? 0;
    if (pnl > 0) s.wins++;
    else if (pnl < 0) s.losses++;
    s.pnl += pnl;
  }
  return out;
}

/** Mean time in seconds between entry and exit */
export const meanHold = (list: readonly Trade[]): number | null => (list.length > 0 ? sum(list, (x) => x.exitT - x.entryT) / list.length : null);
