import { formatVolume } from '../../core/format';
import { figureOf, type FigureKind } from '../../indicators/figures';
import type { Statements } from './api';
import type { Sheet } from './settings';

export type Page = Exclude<Sheet, 'overview' | 'segments' | 'filings'>;

/** The rows of each page; those in a list below another are its parts. */
const PAGES: Record<Page, ReadonlyArray<string | readonly [string, ...string[]]>> = {
  income: [
    'TOTAL_REVENUE', 'COST_OF_GOODS', 'GROSS_PROFIT', ['OPERATING_EXPENSES', 'RESEARCH_AND_DEV', 'SELL_GEN_ADMIN_EXP_TOTAL'], 'OPER_INCOME', 'INTEREST_EXPENSE_ON_DEBT', 'PRETAX_INCOME', 'INCOME_TAX',
    'NET_INCOME', 'EARNINGS_PER_SHARE_BASIC', 'EARNINGS_PER_SHARE_DILUTED', 'DILUTED_SHARES_OUTSTANDING', 'EBITDA',
  ],
  balance: [
    ['TOTAL_ASSETS', 'TOTAL_CURRENT_ASSETS', 'TOTAL_NON_CURRENT_ASSETS'], 'CASH_N_SHORT_TERM_INVEST', 'ACCOUNTS_RECEIVABLES_NET', 'TOTAL_INVENTORY', 'GOODWILL',
    ['TOTAL_LIABILITIES', 'TOTAL_CURRENT_LIABILITIES', 'TOTAL_NON_CURRENT_LIABILITIES'], 'TOTAL_DEBT', 'NET_DEBT', 'TOTAL_EQUITY', 'BOOK_VALUE_PER_SHARE', 'TOTAL_SHARES_OUTSTANDING',
  ],
  cash: [
    ['CASH_F_OPERATING_ACTIVITIES', 'CASH_FLOW_DEPRECATION_N_AMORTIZATION', 'STOCK_BASED_COMPENSATION'], ['CASH_F_INVESTING_ACTIVITIES', 'CAPITAL_EXPENDITURES'],
    ['CASH_F_FINANCING_ACTIVITIES', 'TOTAL_CASH_DIVIDENDS_PAID', 'PURCHASE_OF_STOCK'], 'FREE_CASH_FLOW',
  ],
  ratios: [
    'GROSS_MARGIN', 'OPERATING_MARGIN', 'EBITDA_MARGIN', 'NET_MARGIN', 'FREE_CASH_FLOW_MARGIN', 'RETURN_ON_EQUITY', 'RETURN_ON_ASSETS', 'RETURN_ON_INVESTED_CAPITAL',
    'REVENUE_ONE_YEAR_GROWTH', 'EBITDA_ONE_YEAR_GROWTH', 'NET_INCOME_ONE_YEAR_GROWTH', 'EARNINGS_PER_SHARE_DILUTED_ONE_YEAR_GROWTH', 'FREE_CASH_FLOW_ONE_YEAR_GROWTH',
    'CURRENT_RATIO', 'QUICK_RATIO', 'DEBT_TO_EQUITY', 'DEBT_TO_ASSET', 'DEBT_TO_EBITDA', 'INTERST_COVER', 'DIVIDEND_PAYOUT_RATIO',
  ],
};
/** What a company has not told of in so many of the newest periods is left out. */
const SHOWN = 12;

export interface Row {
  id: string;
  values: Array<number | null>;
  part: boolean;
  /** Undefined for one without parts */
  open?: boolean;
}

export const figureText = (kind: FigureKind, v: number): string =>
  kind === 'money' || kind === 'count' ? formatVolume(v) : kind === 'percent' ? `${v.toFixed(1)}%` : v.toFixed(2);
export const kindOf = (id: string): FigureKind => figureOf(id)?.kind ?? 'money';

/** The place of the same period a year before, -1 for none */
export function yearBefore(ends: readonly string[], i: number): number {
  for (let k = i - 1; k >= 0; k--) {
    const days = (Date.parse(ends[i]) - Date.parse(ends[k])) / 86_400_000;
    if (days > 380) return -1;
    if (days >= 340) return k;
  }
  return -1;
}

/** In percent against a year before; from nothing or a loss there is no growth. */
export function growthAt(ends: readonly string[], values: ReadonlyArray<number | null>, i: number): number | null {
  const [now, old] = [values[i], values[yearBefore(ends, i)] ?? null];
  return now === null || old === null || old <= 0 ? null : (now / old - 1) * 100;
}

/** The rows there are figures for. Parts of a row that is missing stand by themselves. */
export function rowsOf(page: Page, s: Pick<Statements, 'rows'>, open: readonly string[]): Row[] {
  return PAGES[page].flatMap((entry) => {
    const [id, ...parts] = typeof entry === 'string' ? [entry] : entry;
    const row = (x: string, part: boolean): Row[] => (s.rows[x]?.slice(-SHOWN).some((v) => v !== null) ? [{ id: x, values: s.rows[x], part }] : []);
    const top = row(id, false);
    const below = parts.flatMap((x) => row(x, top.length > 0));
    if (top.length === 0) return below;
    if (below.length === 0) return top;
    top[0].open = open.includes(id);
    return top[0].open ? [...top, ...below] : top;
  });
}
