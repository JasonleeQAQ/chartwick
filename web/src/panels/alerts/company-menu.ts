import { contextMenus, type ContextEntry, type MenuTarget } from '../../core/contextmenu';
import { isFundamental } from '../../features/markets/fundamental';
import { FIGURES } from '../../indicators/figures';
import { isHotList, watchlists } from '../watchlist/service';
import { figureName, hasAlert, hasCompany } from './company';
import './company-messages';

/** "Alert when P/E…" for the menus on figures of a company, wherever they are shown. */

/** The figure `id` (a column of the screener) of a symbol, or false where there is no alert on it. */
export const figureAlert = (symbol: string, id: string | undefined, name = figureName(id)): ContextEntry | false =>
  id !== undefined && hasCompany(symbol) && hasAlert(id) && { command: 'alert.create', arg: { symbol, company: { type: 'figure', figure: id } }, label: 'alert.company.when', vars: { name }, icon: 'alarm', variant: true };

/** The same for each stock of a watchlist */
export const listFigureAlert = (watchlist: string | undefined, id: string, name = figureName(id)): ContextEntry | false =>
  watchlist !== undefined && hasAlert(id) && { command: 'alert.create', arg: { watchlist, company: { type: 'figure', figure: id } }, label: 'alert.company.list', vars: { name }, icon: 'alarm', variant: true };

export const reportAlert = (symbol: string, figure: 'eps' | 'revenue'): ContextEntry | false =>
  hasCompany(symbol) && { command: 'alert.create', arg: { symbol, company: { type: 'report', figure } }, label: `alert.company.report.${figure}`, icon: 'alarm', variant: true };

/** A line that can be drawn on the chart, as the details name it */
type Plot = { id: string; inputs?: Record<string, string> };

/** The columns by the ids the reports have for their figures; those of a statement have a period besides. */
const COLUMN: Record<string, string> = {
  GROSS_MARGIN: 'grossM', OPERATING_MARGIN: 'operM', EBITDA_MARGIN: 'ebitdaM', NET_MARGIN: 'netM', FREE_CASH_FLOW_MARGIN: 'fcfM',
  RETURN_ON_EQUITY: 'roe', RETURN_ON_ASSETS: 'roa', RETURN_ON_INVESTED_CAPITAL: 'roic',
  REVENUE_ONE_YEAR_GROWTH: 'revenueG', NET_INCOME_ONE_YEAR_GROWTH: 'incomeG', EARNINGS_PER_SHARE_DILUTED_ONE_YEAR_GROWTH: 'epsG', EBITDA_ONE_YEAR_GROWTH: 'ebitdaG', FREE_CASH_FLOW_ONE_YEAR_GROWTH: 'fcfG',
  TOTAL_REVENUE: 'revenue', GROSS_PROFIT: 'gross', OPER_INCOME: 'oper', EBITDA: 'ebitda', NET_INCOME: 'income', RESEARCH_AND_DEV: 'research', EARNINGS_PER_SHARE_DILUTED: 'epsD',
  CASH_N_SHORT_TERM_INVEST: 'cash', TOTAL_ASSETS: 'assets', TOTAL_LIABILITIES: 'owed', TOTAL_DEBT: 'debt', NET_DEBT: 'netDebt', TOTAL_EQUITY: 'equity', BOOK_VALUE_PER_SHARE: 'book',
  CURRENT_RATIO: 'current', QUICK_RATIO: 'quick', DEBT_TO_EQUITY: 'debtEquity', DEBT_TO_EBITDA: 'debtEbitda', INTERST_COVER: 'cover',
  CASH_F_OPERATING_ACTIVITIES: 'cashOper', CAPITAL_EXPENDITURES: 'capex', FREE_CASH_FLOW: 'fcf', TOTAL_CASH_DIVIDENDS_PAID: 'paidOut', PURCHASE_OF_STOCK: 'buyback', DIVIDEND_PAYOUT_RATIO: 'payout',
};
const PRICED: Record<string, string> = { PRICE_EARNINGS: 'pe', MARKET_CAP: 'cap', PRICE_SALES: 'ps', PRICE_BOOK: 'pb', PRICE_CASH_FLOW: 'pfcf', ENTERPRISE_VALUE: 'ev', ENTERPRISE_VALUE_EBITDA: 'evEbitda' };
const LETTER: Record<string, string> = { FQ: 'q', FY: 'y', TTM: 't' };

/** The column that has what a line on the chart draws: 'pe', 'roe.t'; undefined where there is none */
export function columnOf(plot: Plot): string | undefined {
  if (plot.id === 'lib:dividend_yield') return 'divYield';
  const id = FIGURES.find((f) => f.option === plot.inputs?.Item)?.id;
  if (id === undefined) return undefined;
  if (PRICED[id]) return PRICED[id];
  const column = `${COLUMN[id]}.${LETTER[plot.inputs?.Period ?? '']}`;
  return isFundamental(column) ? column : undefined;
}

/** The columns of the table of the watchlist, by their ids there */
const TABLE: Record<string, string> = { cap: 'cap', pe: 'pe', yield: 'divYield', revenue: 'revenue.t', income: 'income.t', eps: 'epsD.t', paid: 'divShare', amount: 'divShare', exDate: 'exDays' };

type Entry = ContextEntry | false;
/** One on what the pointer is at, else the way to all of them */
const companyItems = (symbol: string, column: string | undefined): Entry[] => {
  const own = figureAlert(symbol, column);
  return [own || (hasCompany(symbol) && { command: 'alert.create', arg: { symbol, company: { type: 'figure', figure: 'pe' } }, label: 'alert.company.any', icon: 'alarm', variant: true })];
};

/** Alerts on a value of the details: on each figure it shows, and on the next report of earnings or revenue */
export function detailItems(symbol: string, block: string, item: { plots?: readonly Plot[]; column?: string } | undefined): Entry[] {
  if (!item) return [];
  const ids = [...new Set([item.column, ...(item.plots ?? []).map(columnOf)])].filter((id) => id !== undefined);
  const about = (family: string): boolean => ids.some((id) => id.startsWith(`${family}.`));
  return [...ids.map((id) => figureAlert(symbol, id)), (block === 'earnings' || about('epsD')) && reportAlert(symbol, 'eps'), about('revenue') && reportAlert(symbol, 'revenue')];
}

/** Adds them to the menus on stocks and their figures. */
export function registerCompanyMenus(): () => void {
  const on = <D>(target: MenuTarget, of: (d: D) => Entry[], order = 30): (() => void) => contextMenus.register(target, (x) => [{ id: 'alert', order, items: of((x.data ?? {}) as D) }], { order: 5 });
  const off = [
    on<{ symbol: string; block: string; item?: { plots?: Plot[]; column?: string } }>('details.block', (d) => detailItems(d.symbol, d.block, d.item), 15),
    on<{ symbol: string; column?: string }>('watchlist.row', (d) => companyItems(d.symbol, d.column)),
    on<{ row: { symbol: string }; column?: string }>('markets.stock', (d) => companyItems(d.row.symbol, d.column)),
    on<{ symbol: string; tab: string; column?: string }>('watchTable.row', (d) => (d.tab === 'earnings' ? [reportAlert(d.symbol, 'eps')] : companyItems(d.symbol, d.tab === 'dividends' ? (TABLE[d.column ?? ''] ?? 'divYield') : TABLE[d.column ?? '']))),
    on<{ symbol: string; next?: { what: string } }>('calendar.company', (d) => [d.next?.what === 'ex' ? figureAlert(d.symbol, 'divYield') : reportAlert(d.symbol, 'eps')]),
    on<{ column?: string }>('watchlist.header', (d) => [listFigureAlert(list(), d.column ?? '')]),
    on<{ col: string | null }>('watchTable.header', (d) => [listFigureAlert(list(), TABLE[d.col ?? ''] ?? '')]),
  ];
  return () => off.forEach((f) => f());
}
const list = (): string | undefined => {
  const id = watchlists.active()?.id;
  return id === undefined || isHotList(id) ? undefined : id;
};
