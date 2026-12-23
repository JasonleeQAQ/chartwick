/** What the server says about a strategy; see "Strategy tester" in docs/API.md. */
type Num = number | null;

export type QtyType = 'percent_of_equity' | 'fixed' | 'cash';
export type CommissionType = 'percent' | 'cash_per_order' | 'cash_per_contract';

export interface StrategyConfig {
  initialCapital: number;
  currency: string;
  qtyType: QtyType;
  qtyValue: number;
  pyramiding: number;
  commissionType: CommissionType;
  commissionValue: number;
  slippage: number;
  fillLimits: number;
  marginLong: number;
  marginShort: number;
  calcOnOrderFills: boolean;
  calcOnEveryTick: boolean;
  calcOnEveryHistoryTick: boolean;
  processOnClose: boolean;
  barMagnifier: boolean;
  closeRule: 'FIFO' | 'ANY';
  riskFreeRate: number;
}

/** Properties the user set over the script's. */
export type StrategyProps = Partial<StrategyConfig>;

export interface StrategyOrder {
  t: number;
  id?: string;
  comment?: string;
  side: 'buy' | 'sell';
  qty: number;
  price: number;
  /** The position after it, below 0 when short */
  pos: number;
  closes?: Array<{ trade: number; t: number; price: number; qty: number; pnl: number }>;
}

/** Comes with every run of a strategy; enough for the chart and the legend. */
export interface StrategyReport {
  config: StrategyConfig;
  script: StrategyConfig;
  summary: {
    equity: Num;
    netProfit: Num;
    netProfitPct: Num;
    openPnl: Num;
    trades: number;
    wins: number;
    winRate: Num;
    profitFactor: Num;
    maxDrawdown: Num;
    maxDrawdownPct: Num;
  };
  open: { side: 'long' | 'short'; qty: Num; avgPrice: Num; entryTime: number; entryId?: string } | null;
  orders: StrategyOrder[];
}

export type FigureKey =
  | 'netProfit' | 'netProfitPct' | 'grossProfit' | 'grossProfitPct' | 'grossLoss' | 'grossLossPct' | 'profitFactor'
  | 'commission' | 'openPnl' | 'openPnlPct' | 'trades' | 'openTrades' | 'wins' | 'losses' | 'even' | 'winRate'
  | 'avgTrade' | 'avgTradePct' | 'avgWin' | 'avgWinPct' | 'avgLoss' | 'avgLossPct' | 'winLossRatio'
  | 'largestWin' | 'largestWinPct' | 'largestWinShare' | 'largestLoss' | 'largestLossPct' | 'largestLossShare'
  | 'netToLargestLoss' | 'outliers' | 'outliersPnl' | 'avgBars' | 'avgBarsWin' | 'avgBarsLoss' | 'winStreak' | 'lossStreak'
  | 'maxContracts' | 'avgMargin' | 'maxMargin' | 'marginEfficiency' | 'marginCalls' | 'marginCallQty' | 'marginCallLargest';
export type Figures = Record<FigureKey, Num>;

export type AccountKey =
  | 'equity' | 'buyHold' | 'buyHoldPct' | 'outperformance' | 'sharpe' | 'sortino' | 'ratioPeriods'
  | 'maxDrawdown' | 'maxDrawdownPct' | 'maxDrawdownClose' | 'maxDrawdownClosePct'
  | 'maxRunup' | 'maxRunupPct' | 'maxRunupClose' | 'maxRunupClosePct'
  | 'avgDrawdown' | 'avgDrawdownPct' | 'avgDrawdownDays' | 'avgRunup' | 'avgRunupPct' | 'avgRunupDays'
  | 'netToDrawdown' | 'cagr' | 'accountSize' | 'returnOnAccount' | 'rejected';
export type Account = Record<AccountKey, Num> & { ratioBasis: 'month' | 'day' };

export interface TradeColumns {
  first: number;
  total: number;
  open: number;
  names: string[];
  side: number[];
  entryT: number[];
  exitT: number[];
  entry: Num[];
  exit: Num[];
  entryId: number[];
  entryMsg: number[];
  exitId: number[];
  exitMsg: number[];
  margin: number[] | null;
  qty: Num[];
  fee: Num[];
  pnl: Num[];
  pct: Num[];
  cum: Num[];
  cumPct: Num[];
  up: Num[];
  upPct: Num[];
  down: Num[];
  downPct: Num[];
  bars: number[];
}

export type PeriodUnit = 'day' | 'week' | 'month' | 'quarter' | 'year';
export interface PeriodRow {
  t: number;
  pnl: Num;
  trades: number;
  hold: Num;
  up: Num;
  down: Num;
}

export interface StrategyNote {
  code: string;
  vars?: Record<string, string | number>;
}

export interface StrategyRange {
  from: number;
  to: number;
  bars: number;
  warmup: number;
}

export interface StrategyDetail {
  rev?: number;
  title: string;
  symbol: string;
  tf: string;
  session?: string;
  timezone: string;
  config: StrategyConfig;
  script: StrategyConfig;
  range: StrategyRange;
  all: Figures;
  long: Figures;
  short: Figures;
  account: Account;
  why: Record<string, string>;
  trades: TradeColumns;
  series: { t: number[]; equity: Num[]; hold: Num[]; margin: Num[]; thin?: boolean };
  swings: Array<{ up?: boolean; from: number; to: number; amount: Num; pct: Num }> | null;
  periods: Partial<Record<PeriodUnit, PeriodRow[] | null>>;
  marginCalls: Array<{ t: number; side: string; qty: Num; price: Num; pnl: Num }> | null;
  notes: StrategyNote[] | null;
}

export interface StrategyVary {
  input: string;
  from?: number;
  to?: number;
  step?: number;
  values?: unknown[];
}

export type Measure = 'netProfit' | 'netProfitPct' | 'trades' | 'winRate' | 'profitFactor' | 'avgTrade' | 'maxDrawdown' | 'maxDrawdownPct' | 'netToDrawdown' | 'sharpe' | 'sortino';
export type TrialRow = Record<Measure, Num> & { values: unknown[]; error?: string; errorZh?: string };
export interface StrategyRuns {
  inputs: string[];
  titles: string[];
  range: StrategyRange;
  rows: TrialRow[] | null;
  notes: StrategyNote[] | null;
}

export interface StrategyJob {
  id: string;
  kind: 'backtest' | 'optimize';
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  phase?: 'loading' | 'running';
  done: number;
  total: number;
  seq: number;
  error?: string;
  detail?: string;
  detailZh?: string;
  report?: StrategyDetail;
  runs?: StrategyRuns;
}
