import type { StrategyConfig, StrategyDetail, TradeColumns } from './types';

/** Made-up reports for the unit tests. */
export const CONFIG: StrategyConfig = {
  initialCapital: 1000,
  currency: 'USD',
  qtyType: 'fixed',
  qtyValue: 1,
  pyramiding: 0,
  commissionType: 'percent',
  commissionValue: 0,
  slippage: 0,
  fillLimits: 0,
  marginLong: 100,
  marginShort: 100,
  calcOnOrderFills: false,
  calcOnEveryTick: false,
  calcOnEveryHistoryTick: false,
  processOnClose: false,
  barMagnifier: false,
  closeRule: 'FIFO',
  riskFreeRate: 2,
};
export const HOUR = 3600;
/** Monday 2024-01-01 00:00 UTC */
export const START = 1_704_067_200;

/** One trade of ten hours for each profit; the odd ones are short. The last stays open when told to. */
export function columns(pnl: number[], open = 0, signals = ['A', 'B']): TradeColumns {
  const of = <T>(f: (p: number, i: number) => T): T[] => pnl.map(f);
  let cum = 0;
  const cums = of((p) => (cum += p));
  return {
    first: 1,
    total: pnl.length,
    open,
    names: ['', ...signals, 'exit'],
    side: of((_, i) => (i % 2 ? -1 : 1)),
    entryT: of((_, i) => START + i * 20 * HOUR),
    exitT: of((_, i) => START + (i * 20 + 10) * HOUR),
    entry: of(() => 100),
    exit: of((p, i) => 100 + (i % 2 ? -p : p)),
    entryId: of((_, i) => 1 + (i % signals.length)),
    entryMsg: of(() => 0),
    exitId: of(() => signals.length + 1),
    exitMsg: of(() => 0),
    margin: null,
    qty: of(() => 1),
    fee: of(() => 0.5),
    pnl,
    pct: pnl,
    cum: cums,
    cumPct: cums.map((c) => c / 10),
    up: of((p) => Math.max(p, 1)),
    upPct: of((p) => Math.max(p, 1)),
    down: of((p) => Math.max(-p, 1)),
    downPct: of((p) => Math.max(-p, 1)),
    bars: of(() => 10),
  };
}

export function detail(pnl: number[], open = 0): StrategyDetail {
  const trades = columns(pnl, open);
  const equity = [1000, ...trades.cum.map((c) => 1000 + (c ?? 0))];
  const none = {} as StrategyDetail['all'];
  return {
    title: 'Sample',
    symbol: 'US:TEST',
    tf: '1h',
    timezone: 'UTC',
    config: CONFIG,
    script: CONFIG,
    range: { from: START, to: START + pnl.length * 20 * HOUR, bars: 20 * pnl.length, warmup: 0 },
    all: { ...none, netProfit: trades.cum.at(-1) ?? 0, netProfitPct: 1, trades: pnl.length - open, wins: 1, winRate: 50, profitFactor: null },
    long: none,
    short: none,
    account: { maxDrawdown: 5, maxDrawdownPct: 0.5, ratioBasis: 'day' } as StrategyDetail['account'],
    why: { 'all.profitFactor': 'no_losses' },
    trades,
    series: { t: [START, ...trades.exitT], equity, hold: equity.map(() => 1000), margin: equity.map(() => 0) },
    swings: null,
    periods: {},
    marginCalls: null,
    notes: null,
  };
}
