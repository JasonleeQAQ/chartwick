/**
 * Columns of what the companies report and pay. Those of a statement are of a period: `roe.t` is the
 * return on equity of the last twelve months, `cash.q` the cash at the end of the last quarter. They are
 * asked for by name (`cols`) and come in `fund`.
 */

export const PERIODS = ['q', 'y', 't'] as const;
export type Period = (typeof PERIODS)[number];

/** Kinds these numbers add to those of `model.ts`: percent with one decimal, as the page of the statements has it, without and with a sign, and the date of an ex-day */
export type FundamentalKind = 'part' | 'growth' | 'date';
type Kind = FundamentalKind | 'money' | 'ratio' | 'place';

/** The figures and the periods each is a column of */
const FAMILIES = {
  grossM: ['qyt', 'part'],
  operM: ['qyt', 'part'],
  ebitdaM: ['qyt', 'part'],
  netM: ['qyt', 'part'],
  fcfM: ['qyt', 'part'],
  roe: ['yt', 'part'],
  roa: ['yt', 'part'],
  roic: ['yt', 'part'],
  revenueG: ['qyt', 'growth'],
  incomeG: ['qyt', 'growth'],
  epsG: ['qyt', 'growth'],
  ebitdaG: ['qyt', 'growth'],
  fcfG: ['qyt', 'growth'],
  revenue: ['qyt', 'money'],
  gross: ['qyt', 'money'],
  oper: ['qyt', 'money'],
  ebitda: ['qyt', 'money'],
  income: ['qyt', 'money'],
  research: ['qyt', 'money'],
  epsD: ['qyt', 'ratio'],
  cash: ['qy', 'money'],
  assets: ['qy', 'money'],
  owed: ['qy', 'money'],
  debt: ['qy', 'money'],
  netDebt: ['qy', 'money'],
  equity: ['qy', 'money'],
  book: ['qy', 'ratio'],
  current: ['qy', 'ratio'],
  quick: ['qy', 'ratio'],
  debtEquity: ['qy', 'ratio'],
  debtEbitda: ['yt', 'ratio'],
  cover: ['yt', 'ratio'],
  cashOper: ['qyt', 'money'],
  capex: ['qyt', 'money'],
  fcf: ['qyt', 'money'],
  paidOut: ['qyt', 'money'],
  buyback: ['qyt', 'money'],
  payout: ['yt', 'part'],
} as const satisfies Record<string, readonly [string, Kind]>;
export type FamilyId = keyof typeof FAMILIES;

/** Those the price of now or the calendar has a part in */
const VALUED = {
  ps: 'ratio',
  pb: 'ratio',
  ptb: 'ratio',
  pfcf: 'ratio',
  evEbitda: 'ratio',
  peg: 'ratio',
  ev: 'money',
  earnYield: 'part',
  buyYield: 'part',
  divYield: 'part',
  divShare: 'ratio',
  divYears: 'place',
  exDays: 'date',
} as const satisfies Record<string, Kind>;
type ValuedId = keyof typeof VALUED;

/** Not each figure is of each period: `FUNDAMENTAL` has those there are. */
export type FundamentalId = `${FamilyId}.${Period}` | ValuedId;

export const familyOf = (id: string): FamilyId | undefined => {
  const at = id.indexOf('.');
  return at > 0 && id.slice(0, at) in FAMILIES ? (id.slice(0, at) as FamilyId) : undefined;
};
export const periodsOf = (family: FamilyId): Period[] => [...FAMILIES[family][0]] as Period[];
export const FUNDAMENTAL = {
  ...VALUED,
  ...Object.fromEntries((Object.keys(FAMILIES) as FamilyId[]).flatMap((f) => periodsOf(f).map((p) => [`${f}.${p}`, FAMILIES[f][1]]))),
} as Record<FundamentalId, Kind>;
export const FUNDAMENTAL_IDS = Object.keys(FUNDAMENTAL) as FundamentalId[];
export const isFundamental = (id: string): id is FundamentalId => id in FUNDAMENTAL;

export const periodOf = (id: string): Period | undefined => (familyOf(id) ? (id.slice(-1) as Period) : undefined);
/** Whether it needs reports in dollars */
export const inDollars = (id: FundamentalId): boolean => FUNDAMENTAL[id] === 'money' || ['epsD', 'book'].includes(familyOf(id) ?? '') || ['ps', 'pb', 'ptb', 'pfcf', 'evEbitda', 'buyYield'].includes(id);
/** The same figure of another period; undefined where there is none */
export function ofPeriod(id: string, period: Period): FundamentalId | undefined {
  const f = familyOf(id);
  return f && periodsOf(f).includes(period) ? `${f}.${period}` : undefined;
}
/** What a menu that names a figure without its period stands for */
export const usual = (f: FamilyId): FundamentalId => `${f}.${periodsOf(f).includes('t') ? 't' : 'q'}`;

/** Parts of the menus */
export const FUNDAMENTAL_GROUPS = {
  valuation: ['ps', 'pb', 'ptb', 'pfcf', 'evEbitda', 'peg', 'ev', 'earnYield', 'buyYield'],
  dividends: ['divYield', 'divShare', 'payout.t', 'divYears', 'exDays', 'paidOut.t'],
  profit: ['grossM.t', 'operM.t', 'ebitdaM.t', 'netM.t', 'fcfM.t', 'roe.t', 'roa.t', 'roic.t'],
  growth: ['revenueG.t', 'incomeG.t', 'epsG.t', 'ebitdaG.t', 'fcfG.t'],
  income: ['revenue.t', 'gross.t', 'oper.t', 'ebitda.t', 'income.t', 'research.t', 'epsD.t'],
  balance: ['cash.q', 'assets.q', 'owed.q', 'debt.q', 'netDebt.q', 'equity.q', 'book.q', 'current.q', 'quick.q', 'debtEquity.q', 'debtEbitda.t', 'cover.t'],
  cashflow: ['cashOper.t', 'capex.t', 'fcf.t', 'buyback.t'],
} as const satisfies Record<string, readonly FundamentalId[]>;
export type FundamentalGroup = keyof typeof FUNDAMENTAL_GROUPS;
export const FUNDAMENTAL_GROUP_IDS = Object.keys(FUNDAMENTAL_GROUPS) as FundamentalGroup[];

export const FUNDAMENTAL_SETS = {
  valuation: ['price', 'cap', 'pe', 'peg', 'ps', 'pb', 'pfcf', 'evEbitda', 'ev'],
  dividends: ['price', 'divYield', 'divShare', 'payout.t', 'divYears', 'exDays', 'paidOut.t', 'fcf.t'],
  profit: ['grossM.t', 'operM.t', 'netM.t', 'fcfM.t', 'roe.t', 'roa.t', 'roic.t', 'cap'],
  growth: ['revenueG.q', 'revenueG.t', 'epsG.q', 'epsG.t', 'incomeG.t', 'ebitdaG.t', 'fcfG.t', 'cap'],
  income: ['revenue.t', 'gross.t', 'oper.t', 'ebitda.t', 'income.t', 'research.t', 'epsD.t'],
  balance: ['cash.q', 'assets.q', 'owed.q', 'debt.q', 'netDebt.q', 'equity.q', 'current.q', 'debtEquity.q'],
  cashflow: ['cashOper.t', 'capex.t', 'fcf.t', 'fcfM.t', 'paidOut.t', 'buyback.t', 'pfcf'],
  share: ['price', 'epsD.t', 'epsG.t', 'pe', 'book.q', 'pb', 'divShare', 'divYield'],
} as const;
export type FundamentalSet = keyof typeof FUNDAMENTAL_SETS;
export const FUNDAMENTAL_SET_IDS = Object.keys(FUNDAMENTAL_SETS) as FundamentalSet[];

type Range = readonly [number | undefined, number | undefined];
const up: Range = [0, undefined];
const down: Range = [undefined, 0];
const grows: readonly Range[] = [up, [10, undefined], [25, undefined], [50, undefined], down, [undefined, -20]];
const large: readonly Range[] = [[1e9, undefined], [1e10, undefined], [1e11, undefined], down];
const FAMILY_RANGES: Partial<Record<FamilyId, readonly Range[]>> = {
  grossM: [[60, undefined], [40, undefined], [20, 40], [undefined, 20]],
  operM: [[30, undefined], [15, undefined], up, down],
  ebitdaM: [[40, undefined], [20, undefined], up, down],
  netM: [[20, undefined], [10, undefined], up, down],
  fcfM: [[20, undefined], [10, undefined], up, down],
  roe: [[25, undefined], [15, undefined], up, down],
  roa: [[10, undefined], [5, undefined], up, down],
  roic: [[20, undefined], [10, undefined], up, down],
  revenueG: grows,
  incomeG: grows,
  epsG: grows,
  ebitdaG: grows,
  fcfG: grows,
  revenue: large,
  gross: large,
  oper: large,
  ebitda: large,
  income: large,
  research: [[1e8, undefined], [1e9, undefined], [1e10, undefined]],
  epsD: [[1, undefined], [5, undefined], up, down],
  cash: large,
  assets: large,
  owed: large,
  debt: [[undefined, 1e9], [1e10, undefined], [1e11, undefined]],
  netDebt: [down, [undefined, 1e9], [1e10, undefined]],
  equity: large,
  current: [[2, undefined], [1, undefined], [undefined, 1]],
  quick: [[1.5, undefined], [1, undefined], [undefined, 1]],
  debtEquity: [[undefined, 0.5], [undefined, 1], [2, undefined]],
  debtEbitda: [[undefined, 1], [undefined, 3], [5, undefined]],
  cover: [[10, undefined], [3, undefined], [undefined, 1.5]],
  cashOper: large,
  capex: [[1e8, undefined], [1e9, undefined], [1e10, undefined]],
  fcf: large,
  paidOut: [[1e8, undefined], [1e9, undefined], [1e10, undefined]],
  buyback: [[1e8, undefined], [1e9, undefined], [1e10, undefined]],
  payout: [[undefined, 30], [30, 60], [60, 100], [100, undefined]],
};

/** Choices offered for a condition, [from, to] */
export const FUNDAMENTAL_RANGES: Partial<Record<FundamentalId, readonly Range[]>> = {
  ps: [[undefined, 1], [undefined, 3], [3, 10], [10, undefined]],
  pb: [[undefined, 1], [undefined, 3], [3, 10], [10, undefined]],
  ptb: [[undefined, 1], [undefined, 3], [3, 10], [10, undefined]],
  pfcf: [[undefined, 15], [15, 30], [30, undefined]],
  evEbitda: [[undefined, 8], [8, 15], [15, 30], [30, undefined]],
  peg: [[undefined, 1], [1, 2], [2, undefined]],
  ev: [[2e11, undefined], [1e10, 2e11], [2e9, 1e10]],
  earnYield: [[10, undefined], [6, undefined], [4, undefined], down],
  buyYield: [[1, undefined], [3, undefined], [5, undefined]],
  divYield: [[0.01, undefined], [2, undefined], [4, undefined], [6, undefined]],
  divYears: [[5, undefined], [10, undefined], [25, undefined]],
  exDays: [[0, 7], [0, 14], [0, 31]],
  ...(Object.fromEntries((Object.keys(FAMILY_RANGES) as FamilyId[]).flatMap((f) => periodsOf(f).map((p) => [`${f}.${p}`, FAMILY_RANGES[f]]))) as Partial<Record<FundamentalId, readonly Range[]>>),
};

type Condition = { col: FundamentalId | 'cap' | 'pe'; from?: number; to?: number };
type Preset = { where: Condition[]; sort: FundamentalId | 'cap' | 'pe'; up: boolean; cols: FundamentalSet };
export const FUNDAMENTAL_PRESETS = {
  bargains: { where: [{ col: 'pe', to: 15 }, { col: 'pfcf', to: 15 }, { col: 'evEbitda', to: 10 }], sort: 'pfcf', up: true, cols: 'valuation' },
  growthPrice: { where: [{ col: 'peg', to: 1 }, { col: 'revenueG.t', from: 10 }], sort: 'peg', up: true, cols: 'valuation' },
  payers: { where: [{ col: 'divYield', from: 3 }, { col: 'payout.t', from: 0, to: 80 }], sort: 'divYield', up: false, cols: 'dividends' },
  raisers: { where: [{ col: 'divYears', from: 10 }], sort: 'divYears', up: false, cols: 'dividends' },
  growing: { where: [{ col: 'revenueG.q', from: 20 }, { col: 'epsG.q', from: 20 }], sort: 'revenueG.q', up: false, cols: 'growth' },
  quality: { where: [{ col: 'roic.t', from: 20 }, { col: 'netM.t', from: 15 }], sort: 'cap', up: false, cols: 'profit' },
  netCash: { where: [{ col: 'netDebt.q', to: 0 }, { col: 'fcf.t', from: 0 }], sort: 'cap', up: false, cols: 'balance' },
} as const satisfies Record<string, Preset>;
export type FundamentalPreset = keyof typeof FUNDAMENTAL_PRESETS;
