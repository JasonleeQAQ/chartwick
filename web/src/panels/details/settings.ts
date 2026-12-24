import { prefs } from '../../core/store';

/** All blocks below the price, in the order they are shown until the user puts them in another. */
export const BLOCKS = ['ranges', 'facts', 'coin', 'chain', 'options', 'news', 'performance', 'rating', 'earnings', 'financials', 'segments', 'dividends', 'seasons', 'risk', 'profile'] as const;
export type BlockId = (typeof BLOCKS)[number];
export const SHEETS = ['overview', 'income', 'balance', 'cash', 'ratios', 'segments', 'filings'] as const;
export type Sheet = (typeof SHEETS)[number];
export const SEGMENT_AXES = ['segment', 'product', 'region'] as const;
export const RATING_TFS = ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1D', '1W', '1M'] as const;

export interface DetailSettings {
  hidden: BlockId[];
  /** All blocks in the user's order; earlier versions show theirs. */
  order: BlockId[];
  /** Interval of the rating */
  tf: string;
  /** The single votes are shown */
  votes: boolean;
  seasons: 'chart' | 'table';
  /** Years in the chart, counted back from the newest */
  years: number[];
  /** Of the reports */
  reports: 'quarters' | 'years' | 'months12';
  /** Which page of the statements is open in the large view */
  sheet: Sheet;
  /** Beside each amount how it has changed in a year */
  growth: boolean;
  /** Rows of the statements whose parts are shown */
  open: string[];
  dividends: 'payments' | 'years' | 'yield';
  /** By what the revenue is divided */
  axis: (typeof SEGMENT_AXES)[number];
  measure: 'revenue' | 'profit';
  /** The parts in percent of the whole */
  share: boolean;
}

/** A block that is not in what is stored, because it is newer, stands behind the one it stands behind by default. */
export function orderOf(raw: unknown): BlockId[] {
  const out = Array.isArray(raw) ? Array.from(new Set(raw)).filter((x): x is BlockId => BLOCKS.includes(x as BlockId)) : [];
  BLOCKS.forEach((b, i) => {
    if (!out.includes(b)) out.splice(i === 0 ? 0 : out.indexOf(BLOCKS[i - 1]) + 1, 0, b);
  });
  return out;
}

/** One block goes to the place of another, and that one and those between make room. */
export function moved(order: readonly BlockId[], id: BlockId, to: BlockId): BlockId[] {
  const at = order.indexOf(to);
  const out = order.filter((b) => b !== id);
  out.splice(at, 0, id);
  return out;
}

const KEY = 'details.view';

/** What is stored may come from another version. */
export function readDetails(raw: unknown): DetailSettings {
  const o = (raw ?? {}) as Partial<Record<keyof DetailSettings, unknown>>;
  const { hidden, years, open } = o;
  return {
    hidden: Array.isArray(hidden) ? BLOCKS.filter((b) => hidden.includes(b)) : [],
    order: orderOf(o.order),
    tf: RATING_TFS.find((t) => t === o.tf) ?? '1D',
    votes: o.votes === true,
    seasons: o.seasons === 'table' ? 'table' : 'chart',
    years: Array.isArray(years) ? years.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < 30) : [0, 1, 2, 3],
    reports: o.reports === 'years' || o.reports === 'months12' ? o.reports : 'quarters',
    sheet: SHEETS.find((s) => s === o.sheet) ?? 'overview',
    growth: o.growth === true,
    open: Array.isArray(open) ? open.filter((x): x is string => typeof x === 'string').slice(0, 40) : [],
    dividends: o.dividends === 'years' || o.dividends === 'yield' ? o.dividends : 'payments',
    axis: SEGMENT_AXES.find((a) => a === o.axis) ?? 'segment',
    measure: o.measure === 'profit' ? 'profit' : 'revenue',
    share: o.share === true,
  };
}

export const detailSettings = {
  get: (): DetailSettings => readDetails(prefs.get<unknown>(KEY, undefined)),
  set: (part: Partial<DetailSettings>): void => prefs.set(KEY, { ...detailSettings.get(), ...part }),
  on: (fn: () => void): (() => void) => prefs.on(KEY, fn),
};
