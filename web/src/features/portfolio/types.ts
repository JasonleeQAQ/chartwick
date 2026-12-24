/** What a portfolio is stored as, and what the server works out from it. The rules are in docs/PORTFOLIO.md. */

export const TYPES = ['buy', 'sell', 'short', 'cover', 'deposit', 'withdrawal', 'dividend', 'fee', 'split'] as const;
export type TxType = (typeof TYPES)[number];

/** Numbers are texts, so that they stay what was typed. */
export interface Tx {
  id: string;
  type: TxType;
  /** 2025-03-14 */
  date: string;
  /** Place among those of one day */
  seq: number;
  /** The moment, in Unix seconds, where it is known */
  at?: number;
  symbol?: string;
  qty?: string;
  price?: string;
  amount?: string;
  fee?: string;
  currency?: string;
  rate?: string;
  /** New shares for old ones, '4:1' */
  ratio?: string;
  note?: string;
}

export const CASH = ['auto', 'on', 'off'] as const;
export type Cash = (typeof CASH)[number];

export interface Portfolio {
  name: string;
  currency: string;
  /** '' for none */
  benchmark: string;
  cash: Cash;
  /** Percent a year */
  riskFree: number;
  createdAt: number;
  /** Keys of offers that are not wanted */
  skip?: string[];
  txs: Tx[];
}

export type Meta = Omit<Portfolio, 'txs' | 'skip'>;

export const CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CNY', 'HKD', 'CHF', 'AUD', 'CAD', 'NZD'] as const;
export const MOST_TXS = 10_000;
export const MOST_SYMBOLS = 200;
export const MOST_PORTFOLIOS = 100;
export const NOTE_LENGTH = 500;
export const NAME_LENGTH = 80;

export interface Problem {
  tx: string;
  code: string;
  counted: 'all' | 'part' | 'none';
  held?: string;
  close?: string;
}

export interface Holding {
  symbol: string;
  short: boolean;
  name: string;
  kind: string;
  currency: string;
  point: number;
  qty: string;
  average: number;
  cost: number;
  ownCost: number;
  price: number | null;
  priceOn: string;
  traded: boolean;
  rate: number | null;
  value: number | null;
  realised: number;
  ownRealised: number;
  income: number;
  fees: number;
  in: number;
  out: number;
  before: number;
  dayIn: number;
  dayOut: number;
  first: string;
  last: string;
  /** Money-weighted, null before a year is over */
  yearly: number | null;
}

export interface Fall {
  depth: number;
  peak: string;
  bottom: string;
  end: string;
}

export const SPANS = ['1M', '3M', '6M', 'YTD', '1Y', '3Y', '5Y', 'All'] as const;
export type SpanId = (typeof SPANS)[number];

type Known = number | null;
export interface Span {
  id: SpanId;
  from: string;
  days: number;
  return: Known;
  yearly: Known;
  money: Known;
  moneyYear: Known;
  gain: number;
  benchmark: Known;
  deviation: Known;
  sharpe: Known;
  sortino?: Known;
  /** Moves with the benchmark: 1 as much as it does */
  beta?: Known;
  perYear: number;
  fall: Fall | null;
}

export interface Year {
  year: number;
  months: Known[];
  total: Known;
  benchmark: Known;
}

export interface Gap {
  symbol: string;
  from: string;
  to: string;
  why: 'before' | 'gap' | 'after' | 'none';
  used: 'close' | 'trade';
  price: number;
  of: string;
}

export interface Offer {
  key: string;
  kind: 'split' | 'dividend';
  symbol: string;
  date: string;
  held: string;
  short: boolean;
  ratio?: string;
  amount?: string;
  each?: string;
  currency?: string;
  paid?: string;
}

export interface Report {
  id: string;
  rev: number;
  asOf: number;
  currency: string;
  from: string;
  to: string;
  cash: boolean;
  free: number;
  value: number;
  invested: number;
  before: number;
  dayIn: number;
  dayOut: number;
  fees: number;
  holdings: Holding[];
  benchmark: { symbol: string; name: string; currency: string; converted: boolean; total: boolean; known: boolean } | null;
  series: { t: string[]; value: number[]; invested: number[]; growth: Known[]; benchmark: Known[] };
  spans: Span[];
  years: Year[];
  /** Dividends less tax by month, the newest year first; a server from before has none */
  income?: Array<{ year: number; months: number[]; total: number }>;
  rates: Array<{ currency: string; pairs: string[]; rate: number; on: string; older?: string }>;
  /** The first of them; how many more there are */
  problems: Problem[];
  moreProblems?: number;
  gaps: Gap[];
  moreGaps?: number;
  offers: Offer[];
  pending: string[];
  failed: string[];
  unsplit: string[];
  lowered: string[];
  sources: string[];
  broken?: string;
}
