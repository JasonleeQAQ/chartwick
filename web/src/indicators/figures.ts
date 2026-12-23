/** The figures of the library's script "financials": their ids on the server, the script's own names for them, and what kind of number each is. */
export type FigureKind = 'money' | 'share' | 'count' | 'percent' | 'ratio';
export type FigureGroup = 'income' | 'balance' | 'cash' | 'ratios' | 'price';
export interface Figure {
  id: string;
  /** The value of the script's input "Item" */
  option: string;
  group: FigureGroup;
  kind: FigureKind;
}

const of = (group: FigureGroup, list: ReadonlyArray<readonly [id: string, option: string, kind?: FigureKind]>): Figure[] => list.map(([id, option, kind = 'money']) => ({ id, option, group, kind }));

export const FIGURES: readonly Figure[] = [
  ...of('income', [
    ['TOTAL_REVENUE', 'Revenue'],
    ['REVENUE_ONE_YEAR_GROWTH', 'Revenue growth %', 'percent'],
    ['COST_OF_GOODS', 'Cost of revenue'],
    ['GROSS_PROFIT', 'Gross profit'],
    ['OPERATING_EXPENSES', 'Operating expenses'],
    ['RESEARCH_AND_DEV', 'Research and development'],
    ['SELL_GEN_ADMIN_EXP_TOTAL', 'Selling, general and administrative'],
    ['OPER_INCOME', 'Operating income'],
    ['EBITDA', 'EBITDA'],
    ['EBITDA_ONE_YEAR_GROWTH', 'EBITDA growth %', 'percent'],
    ['INTEREST_EXPENSE_ON_DEBT', 'Interest expense'],
    ['PRETAX_INCOME', 'Pretax income'],
    ['INCOME_TAX', 'Income tax'],
    ['NET_INCOME', 'Net income'],
    ['NET_INCOME_ONE_YEAR_GROWTH', 'Net income growth %', 'percent'],
    ['EARNINGS_PER_SHARE_BASIC', 'EPS basic', 'share'],
    ['EARNINGS_PER_SHARE_DILUTED', 'EPS diluted', 'share'],
    ['EARNINGS_PER_SHARE_DILUTED_ONE_YEAR_GROWTH', 'EPS diluted growth %', 'percent'],
    ['DILUTED_SHARES_OUTSTANDING', 'Diluted shares', 'count'],
  ]),
  ...of('balance', [
    ['TOTAL_ASSETS', 'Total assets'],
    ['TOTAL_CURRENT_ASSETS', 'Current assets'],
    ['CASH_N_SHORT_TERM_INVEST', 'Cash and short-term investments'],
    ['CASH_N_EQUIVALENTS', 'Cash and equivalents'],
    ['ACCOUNTS_RECEIVABLES_NET', 'Receivables'],
    ['TOTAL_INVENTORY', 'Inventory'],
    ['TOTAL_NON_CURRENT_ASSETS', 'Non-current assets'],
    ['GOODWILL', 'Goodwill'],
    ['TOTAL_LIABILITIES', 'Total liabilities'],
    ['TOTAL_CURRENT_LIABILITIES', 'Current liabilities'],
    ['TOTAL_NON_CURRENT_LIABILITIES', 'Non-current liabilities'],
    ['TOTAL_EQUITY', 'Total equity'],
    ['TOTAL_DEBT', 'Total debt'],
    ['NET_DEBT', 'Net debt'],
    ['BOOK_VALUE_PER_SHARE', 'Book value per share', 'share'],
    ['TOTAL_SHARES_OUTSTANDING', 'Shares outstanding', 'count'],
  ]),
  ...of('cash', [
    ['CASH_F_OPERATING_ACTIVITIES', 'Operating cash flow'],
    ['CASH_FLOW_DEPRECATION_N_AMORTIZATION', 'Depreciation and amortization'],
    ['STOCK_BASED_COMPENSATION', 'Stock-based compensation'],
    ['CASH_F_INVESTING_ACTIVITIES', 'Investing cash flow'],
    ['CAPITAL_EXPENDITURES', 'Capital expenditures'],
    ['CASH_F_FINANCING_ACTIVITIES', 'Financing cash flow'],
    ['TOTAL_CASH_DIVIDENDS_PAID', 'Dividends paid'],
    ['PURCHASE_OF_STOCK', 'Share repurchases'],
    ['FREE_CASH_FLOW', 'Free cash flow'],
    ['FREE_CASH_FLOW_ONE_YEAR_GROWTH', 'Free cash flow growth %', 'percent'],
  ]),
  ...of('ratios', [
    ['GROSS_MARGIN', 'Gross margin %', 'percent'],
    ['OPERATING_MARGIN', 'Operating margin %', 'percent'],
    ['EBITDA_MARGIN', 'EBITDA margin %', 'percent'],
    ['NET_MARGIN', 'Net margin %', 'percent'],
    ['FREE_CASH_FLOW_MARGIN', 'Free cash flow margin %', 'percent'],
    ['RETURN_ON_EQUITY', 'Return on equity %', 'percent'],
    ['RETURN_ON_ASSETS', 'Return on assets %', 'percent'],
    ['RETURN_ON_INVESTED_CAPITAL', 'Return on invested capital %', 'percent'],
    ['CURRENT_RATIO', 'Current ratio', 'ratio'],
    ['QUICK_RATIO', 'Quick ratio', 'ratio'],
    ['DEBT_TO_EQUITY', 'Debt to equity', 'ratio'],
    ['DEBT_TO_ASSET', 'Debt to assets', 'ratio'],
    ['DEBT_TO_EBITDA', 'Debt to EBITDA', 'ratio'],
    ['INTERST_COVER', 'Interest coverage', 'ratio'],
    ['DIVIDEND_PAYOUT_RATIO', 'Dividend payout ratio %', 'percent'],
  ]),
  ...of('price', [
    ['PRICE_EARNINGS', 'Price to earnings', 'ratio'],
    ['PRICE_SALES', 'Price to sales', 'ratio'],
    ['PRICE_BOOK', 'Price to book', 'ratio'],
    ['PRICE_CASH_FLOW', 'Price to free cash flow', 'ratio'],
    ['MARKET_CAP', 'Market value'],
  ]),
];

const byId = new Map(FIGURES.map((f) => [f.id, f]));
export const figureOf = (id: string): Figure | undefined => byId.get(id);

export type FigurePeriod = 'FQ' | 'FY' | 'TTM';
