import type { StrategyDetail, TradeColumns } from './types';

export interface Trade {
  /** Place in the columns */
  i: number;
  /** Its number, counted from the first trade of the test */
  no: number;
  open: boolean;
  /** Closed by a margin call */
  margin: boolean;
  side: 1 | -1;
  entryT: number;
  exitT: number;
  entry: number | null;
  exit: number | null;
  entrySignal: string;
  exitSignal: string;
  qty: number | null;
  fee: number | null;
  pnl: number | null;
  pct: number | null;
  cum: number | null;
  cumPct: number | null;
  up: number | null;
  upPct: number | null;
  down: number | null;
  downPct: number | null;
  bars: number;
}

export const tradeCount = (c: TradeColumns): number => c.side.length;

const marginSets = new WeakMap<TradeColumns, Set<number>>();
function byMargin(c: TradeColumns): Set<number> {
  let set = marginSets.get(c);
  if (!set) marginSets.set(c, (set = new Set(c.margin ?? [])));
  return set;
}

export function tradeAt(c: TradeColumns, i: number): Trade {
  const name = (id: number, msg: number): string => c.names[msg] || c.names[id] || '';
  return {
    i,
    no: c.first + i,
    open: i >= c.side.length - c.open,
    margin: byMargin(c).has(i),
    side: c.side[i] < 0 ? -1 : 1,
    entryT: c.entryT[i],
    exitT: c.exitT[i],
    entry: c.entry[i],
    exit: c.exit[i],
    entrySignal: name(c.entryId[i], c.entryMsg[i]),
    exitSignal: name(c.exitId[i], c.exitMsg[i]),
    qty: c.qty[i],
    fee: c.fee[i],
    pnl: c.pnl[i],
    pct: c.pct[i],
    cum: c.cum[i],
    cumPct: c.cumPct[i],
    up: c.up[i],
    upPct: c.upPct[i],
    down: c.down[i],
    downPct: c.downPct[i],
    bars: c.bars[i],
  };
}

/** The trades that are closed: what every figure is made of. */
export function closedTrades(d: StrategyDetail): Trade[] {
  const n = tradeCount(d.trades) - d.trades.open;
  return Array.from({ length: Math.max(0, n) }, (_, i) => tradeAt(d.trades, i));
}

export type TradeFilter = 'all' | 'long' | 'short' | 'win' | 'loss' | 'open' | 'margin';
export const TRADE_FILTERS: TradeFilter[] = ['all', 'long', 'short', 'win', 'loss', 'open', 'margin'];

const FITS: Record<TradeFilter, (x: Trade) => boolean> = {
  all: () => true,
  long: (x) => x.side > 0,
  short: (x) => x.side < 0,
  win: (x) => !x.open && (x.pnl ?? 0) > 0,
  loss: (x) => !x.open && (x.pnl ?? 0) < 0,
  open: (x) => x.open,
  margin: (x) => x.margin,
};

export type TradeValue = (x: Trade) => number | string | null;

/** The trades a list shows, in its order. Trades without a value come last, equal ones in the order of the numbers. */
export function pickTrades(list: readonly Trade[], filter: TradeFilter, query: string, value: TradeValue, dir: 'asc' | 'desc'): Trade[] {
  const q = query.trim().toLowerCase();
  const sign = dir === 'asc' ? 1 : -1;
  return list
    .filter((x) => FITS[filter](x) && (!q || String(x.no) === q || x.entrySignal.toLowerCase().includes(q) || x.exitSignal.toLowerCase().includes(q)))
    .map((x) => ({ x, v: value(x) }))
    .sort((a, b) => {
      if (a.v === null || b.v === null) return Number(a.v === null) - Number(b.v === null) || sign * (a.x.no - b.x.no);
      const d = typeof a.v === 'string' && typeof b.v === 'string' ? a.v.localeCompare(b.v) : Number(a.v) - Number(b.v);
      return sign * (d || a.x.no - b.x.no);
    })
    .map((e) => e.x);
}
