import { count, money, percent, ratio } from './format';
import type { AccountKey, FigureKey, Figures, StrategyDetail } from './types';

type Kind = 'money' | 'percent' | 'ratio' | 'count' | 'bars' | 'days' | 'quantity';

/** One line of a table of figures: of both sides and each of them, or of the account. */
export interface FigureRow {
  /** i18n: strategy.fig.<key>, its explanation strategy.fig.<key>.tip */
  key: string;
  kind: Kind;
  /** The same as a percentage, written below */
  pct?: string;
  account?: boolean;
  /** Colour by the sign */
  signed?: boolean;
  value?(d: StrategyDetail): number | null;
}

export interface FigureGroup {
  title: string;
  rows: FigureRow[];
}

const side = (key: FigureKey, kind: Kind, pct?: FigureKey, signed = false): FigureRow => ({ key, kind, pct, signed });
const account = (key: AccountKey, kind: Kind, pct?: AccountKey, signed = false): FigureRow => ({ key, kind, pct, signed, account: true });

export const PERFORMANCE: FigureGroup[] = [
  {
    title: 'strategy.group.profit',
    rows: [
      { key: 'initialCapital', kind: 'money', account: true, value: (d) => d.config.initialCapital },
      side('openPnl', 'money', 'openPnlPct', true),
      side('netProfit', 'money', 'netProfitPct', true),
      side('grossProfit', 'money', 'grossProfitPct'),
      side('grossLoss', 'money', 'grossLossPct'),
      side('commission', 'money'),
      side('avgTrade', 'money', 'avgTradePct', true),
      side('maxContracts', 'quantity'),
    ],
  },
  { title: 'strategy.group.benchmark', rows: [account('buyHold', 'money', 'buyHoldPct', true), account('outperformance', 'money', undefined, true)] },
  {
    title: 'strategy.group.growth',
    rows: [account('cagr', 'percent', undefined, true), account('accountSize', 'money'), account('returnOnAccount', 'percent', undefined, true), side('netToLargestLoss', 'percent')],
  },
  {
    title: 'strategy.group.runups',
    rows: [account('avgRunupDays', 'days'), account('avgRunup', 'money', 'avgRunupPct'), account('maxRunupClose', 'money', 'maxRunupClosePct'), account('maxRunup', 'money', 'maxRunupPct')],
  },
  {
    title: 'strategy.group.drawdowns',
    rows: [
      account('avgDrawdownDays', 'days'),
      account('avgDrawdown', 'money', 'avgDrawdownPct'),
      account('maxDrawdownClose', 'money', 'maxDrawdownClosePct'),
      account('maxDrawdown', 'money', 'maxDrawdownPct'),
      account('netToDrawdown', 'ratio'),
    ],
  },
  {
    title: 'strategy.group.margin',
    rows: [
      side('avgMargin', 'money'),
      side('maxMargin', 'money'),
      side('marginEfficiency', 'ratio'),
      side('marginCalls', 'count'),
      side('marginCallQty', 'quantity'),
      side('marginCallLargest', 'quantity'),
      account('rejected', 'count'),
    ],
  },
];

export const TRADE_FIGURES: FigureGroup[] = [
  {
    title: 'strategy.group.trades',
    rows: [side('trades', 'count'), side('openTrades', 'count'), side('wins', 'count'), side('losses', 'count'), side('even', 'count'), side('winRate', 'percent')],
  },
  {
    title: 'strategy.group.averages',
    rows: [side('avgTrade', 'money', 'avgTradePct', true), side('avgWin', 'money', 'avgWinPct'), side('avgLoss', 'money', 'avgLossPct'), side('winLossRatio', 'ratio')],
  },
  {
    title: 'strategy.group.extremes',
    rows: [
      side('largestWin', 'money', 'largestWinPct'),
      side('largestWinShare', 'percent'),
      side('largestLoss', 'money', 'largestLossPct'),
      side('largestLossShare', 'percent'),
      side('outliers', 'count'),
      side('outliersPnl', 'money', undefined, true),
    ],
  },
  {
    title: 'strategy.group.length',
    rows: [side('avgBars', 'bars'), side('avgBarsWin', 'bars'), side('avgBarsLoss', 'bars'), side('winStreak', 'count'), side('lossStreak', 'count')],
  },
];

export const RATIOS: FigureGroup[] = [
  { title: 'strategy.group.riskReturn', rows: [account('sharpe', 'ratio', undefined, true), account('sortino', 'ratio', undefined, true), account('ratioPeriods', 'count')] },
  {
    title: 'strategy.group.profitRatios',
    rows: [side('profitFactor', 'ratio'), side('winLossRatio', 'ratio'), side('winRate', 'percent'), account('netToDrawdown', 'ratio'), side('netToLargestLoss', 'percent'), side('marginEfficiency', 'ratio')],
  },
  { title: 'strategy.group.growth', rows: [account('cagr', 'percent', undefined, true), account('returnOnAccount', 'percent', undefined, true)] },
];

export const SIDES = ['all', 'long', 'short'] as const;
export type Side = (typeof SIDES)[number];

export interface Figure {
  value: number | null;
  pct?: number | null;
  /** Why there is no value: strategy.why.<reason> */
  why?: string;
}

/** The figure of a row for one column; null where a column has none (the account knows no sides). */
export function figureOf(d: StrategyDetail, row: FigureRow, of: Side): Figure | null {
  if (row.account) {
    if (of !== 'all') return null;
    if (row.value) return { value: row.value(d) };
    const a = d.account as unknown as Record<string, number | null>;
    return { value: a[row.key] ?? null, pct: row.pct ? (a[row.pct] ?? null) : undefined, why: d.why[`account.${row.key}`] };
  }
  const f: Figures = d[of];
  return { value: f[row.key as FigureKey] ?? null, pct: row.pct ? (f[row.pct as FigureKey] ?? null) : undefined, why: d.why[`${of}.${row.key}`] };
}

export function figureText(kind: Kind, v: number | null, signed = false): string {
  switch (kind) {
    case 'money':
      return money(v, signed);
    case 'percent':
      return percent(v, signed);
    case 'count':
      return count(v);
    case 'bars':
    case 'days':
      return ratio(v, 1);
    case 'quantity':
      return v === null ? money(null) : ratio(Number(v.toPrecision(8)), Math.abs(v) >= 100 || Number.isInteger(v) ? 0 : 4);
    default:
      return ratio(v);
  }
}
