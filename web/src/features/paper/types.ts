/** What the server's paper trading engine sends; docs/API.md, "Paper trading". */
export type Side = 'buy' | 'sell';
export type OrderType = 'market' | 'limit' | 'stop' | 'stop_limit' | 'trailing';
export type Tif = 'gtc' | 'day' | 'gtd';
export type OrderStatus = 'working' | 'filled' | 'cancelled' | 'rejected' | 'expired';

export interface Trail {
  value: number;
  unit: 'price' | 'ticks' | 'percent';
}

export interface Level {
  tp?: number;
  sl?: number;
  trail?: Trail;
  percent: number;
}

export interface PaperOrder {
  id: string;
  clientId?: string;
  symbol: string;
  side: Side;
  type: OrderType;
  qty: number;
  limit?: number;
  stop?: number;
  trail?: Trail;
  triggered?: boolean;
  tif: Tif;
  expiresAt?: number;
  levels?: Level[];
  role?: 'tp' | 'sl';
  group?: string;
  whole?: boolean;
  from?: string;
  status: OrderStatus;
  reason?: string;
  createdAt: number;
  doneAt?: number;
  fillPrice?: number;
  fillQty?: number;
  fee?: number;
}

export interface OrderRequest {
  clientId?: string;
  symbol: string;
  side: Side;
  type: OrderType;
  qty: number;
  limit?: number;
  stop?: number;
  trail?: Trail;
  tif?: Tif;
  expiresAt?: number;
  levels?: Level[];
  /** A second entry of the symbol: when one of the two fills, the other is cancelled */
  oco?: Omit<OrderRequest, 'symbol' | 'clientId' | 'oco'>;
}

export type OrderChange = Partial<Pick<OrderRequest, 'qty' | 'limit' | 'stop' | 'trail' | 'tif' | 'expiresAt' | 'levels'>> & {
  /** The entry to become a pair with, '' to be by itself again */
  oco?: string;
};

export interface Position {
  symbol: string;
  /** Negative: short */
  qty: number;
  avg: number;
  openedAt: number;
  fees: number;
  realized: number;
}

export interface Facts {
  class: AssetClass;
  currency: string;
  tick: number;
  /** Money per 1.0 of price and unit */
  point: number;
  /** Account currency per unit of the symbol's */
  rate: number;
}
export type AssetClass = 'stock' | 'future' | 'index' | 'fx' | 'crypto';

export interface AccountSettings {
  leverage: Partial<Record<AssetClass, number>>;
  commission: { type: 'percent' | 'unit' | 'order'; value: number };
  slippage: number;
  extended: boolean;
  /** Percent of a dividend that is kept back */
  dividendTax?: number;
  goal?: { profit: number; loss: number };
}

export interface PaperAccount {
  id: string;
  /** '' for the first one, which is named by the front end */
  name: string;
  kind: 'paper' | 'replay';
  currency: string;
  start: number;
  balance: number;
  settings: AccountSettings;
  createdAt: number;
  resetAt: number;
  rev: number;
  clock?: number;
  fillSeq: number;
  fees: number;
  realized: number;
  /** By dividends, less what short positions paid */
  earned?: number;
  /** Dividends that are earned and not paid yet */
  due?: Payout[];
  maxDD: number;
  maxDDPct: number;
  positions: Record<string, Position>;
  orders: PaperOrder[];
  marks: Record<string, { price: number; t: number }>;
  /** Up to when the bars of a symbol have filled its orders */
  checked?: Record<string, number>;
  facts: Record<string, Facts>;
  figures: { equity: number; unrealized: number; used: number; available: number; orderMargin: number; liquidation: Record<string, number> };
  /** Orders in the history */
  closed: number;
}

/** A dividend of what was held when its ex-date began. */
export interface Payout {
  symbol: string;
  ex: number;
  pay: number;
  /** No source has the day of payment: `pay` is 30 days after the ex-date */
  untold?: boolean;
  /** Negative: short, and it is paid instead of received */
  qty: number;
  each: number;
  currency: string;
  /** In the account's currency, as `amount` */
  tax?: number;
  amount: number;
  t?: number;
}

export interface Fill {
  id: number;
  orderId: string;
  symbol: string;
  side: Side;
  qty: number;
  price: number;
  fee: number;
  pnl: number;
  closed?: number;
  role?: 'tp' | 'sl';
  reason?: string;
  t: number;
  at: number;
  source: 'quote' | 'minute' | 'replay';
}

export interface Trade {
  id: number;
  symbol: string;
  side: 'long' | 'short';
  qty: number;
  entry: number;
  exit: number;
  entryTime: number;
  exitTime: number;
  fee: number;
  pnl: number;
  percent: number;
  why?: string;
}

export interface JournalEntry {
  t: number;
  kind: string;
  args?: Record<string, string | number | boolean>;
}

export interface LedgerRow {
  t: number;
  kind: 'start' | 'trade' | 'fee' | 'dividend';
  symbol?: string;
  amount: number;
  before: number;
  after: number;
}

export interface Stats {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  net: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number;
  average: number;
  averageWin: number;
  averageLoss: number;
  largestWin: number;
  largestLoss: number;
  winStreak: number;
  lossStreak: number;
  held: number;
  fees: number;
}

export interface Report {
  all: Stats;
  long: Stats;
  short: Stats;
  maxDD: number;
  maxDDPct: number;
  sharpe: number;
  sortino: number;
  returnPct: number;
  commission: number;
  dividends?: number;
}

export interface History {
  id: string;
  rev: number;
  history: PaperOrder[];
  fills: Fill[];
  trades: Trade[];
  journal: JournalEntry[];
  ledger: LedgerRow[];
  equity: Array<{ t: number; equity: number; balance: number }>;
  payouts: Payout[];
  report: Report;
}

export interface PaperEvent {
  kind: 'filled' | 'placed' | 'modified' | 'cancelled' | 'rejected' | 'expired' | 'protected' | 'margin_call' | 'dividend';
  order?: PaperOrder;
  fill?: Fill;
  payout?: Payout;
}

export interface Reply {
  account: PaperAccount;
  order?: PaperOrder;
  events?: PaperEvent[];
}

/** Bars of a replay the engine is to know before it acts. */
export interface Feed {
  symbol: string;
  size: number;
  bars: Array<{ t: number; o: number; h: number; l: number; c: number }>;
}

export interface Backup {
  file: string;
  time: number;
  name: string;
  currency: string;
  balance: number;
  trades: number;
}

export interface AccountInput {
  name?: string;
  kind?: 'paper' | 'replay';
  currency?: string;
  start?: number;
  settings?: Partial<AccountSettings>;
}

/** What a ticket needs to know of a symbol. */
export interface About {
  symbol: string;
  facts: Facts;
  /** Would a market order fill now? */
  open: boolean;
  price: number;
  t: number;
}
