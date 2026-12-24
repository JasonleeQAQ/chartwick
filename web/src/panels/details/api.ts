import { coinOf, deribit } from '../../features/options/coins';
import type { Overview } from '../../features/options/data';
import { getEvents, type CorporateEvent } from '../../chart/events/source';
import { ApiError, getBars, getSymbolInfo, request } from '../../net/api';
import type { SymbolInfo } from '../../net/types';
import { loadFuture, type FutureMove } from './futures';
import { segmentsOffer } from './offer';

/** Replies of /api/stats; docs/API.md, "Figures of a symbol". Dates are YYYY-MM-DD. */
export interface Extreme {
  price: number;
  date: string;
}

export interface Stats {
  source: string;
  asOf: number;
  since: string;
  day: { date: string; open: number; high: number; low: number; close: number; volume: number | null; before: number | null; over: boolean } | null;
  low52: Extreme | null;
  high52: Extreme | null;
  volume10: number | null;
  volume30: number | null;
  spans: Array<{ id: string; base: number; date: string }>;
  beta: Array<{ years: number; value: number; every: 'day' | 'week'; count: number }>;
  volatility: Record<'day' | 'week' | 'month' | 'year', number | null>;
  ownMarket?: boolean;
}

export interface SeasonYear {
  year: number;
  months: Array<number | null>;
  total: number | null;
  /** Day of a leap year, percent since the last close of the year before */
  days: Array<[number, number]>;
}

export interface Seasons {
  source: string;
  asOf: number;
  years: SeasonYear[];
  months: Array<{ mean: number | null; up: number | null; years: number }>;
  /** 2026-12, or '' */
  running: string;
}

export interface Vote {
  id: string;
  value: number | null;
  vote: -1 | 0 | 1;
}

export interface Rating {
  tf: string;
  source: string;
  /** Opening time of the bar, seconds; 0 without bars */
  time: number;
  bars: number;
  rating: number;
  averages: number;
  oscillators: number;
  votes: { averages: Vote[]; oscillators: Vote[] };
}

/** Replies of /api/company/… and /api/news; docs/API.md, "Company, coin and news". Texts are from outside. */
export interface Profile {
  name?: string;
  nameZh?: string;
  shortZh?: string;
  industry?: string;
  industryZh?: string;
  about?: string;
  aboutUrl?: string;
  aboutZh?: string;
  aboutZhUrl?: string;
  /** Who wrote it: Eastmoney or Wikipedia */
  aboutZhBy?: string;
  website?: string;
  employees?: number;
  founded?: string;
  address?: string;
  chair?: string;
  isin?: string;
  receipt?: boolean;
  sources: string[];
  /** Its first day at the exchange it is at now */
  listing?: { date: string; exchange?: string; price?: number };
}

export interface Period {
  end: string;
  revenue: number | null;
  operating: number | null;
  income: number | null;
  /** Diluted, in the shares of today */
  eps: number | null;
  epsFiled?: string;
  cash: number | null;
  assets: number | null;
  liabilities: number | null;
  equity: number | null;
  /** The year less its first nine months */
  derived?: boolean;
}

export interface Amount {
  value: number;
  date: string;
  filed: string;
}

export interface Financials {
  name: string;
  currency: string;
  years: Period[];
  quarters: Period[];
  eps12?: Amount;
  /** Those the figures a share were brought over */
  splits?: Array<{ date: string; ratio: string }>;
  /** No source told of splits: figures a share are as filed */
  splitsUnknown?: boolean;
  filed: string;
  source: string;
}

/** Reply of /api/company/statements: the figures by their ids, one for each of `ends`, the oldest first */
export interface Statements {
  currency: string;
  period: 'FQ' | 'FY' | 'TTM';
  /** False for a company that reports once a year */
  quarterly: boolean;
  /** Why there is no period: the company reports once a year, has not filed for long enough, or a quarter between is not known */
  why?: 'yearly' | 'few' | 'gap';
  ends: string[];
  /** When each was first filed */
  filed: string[];
  rows: Record<string, Array<number | null>>;
  splits?: Array<{ date: string; ratio: string }>;
  splitsUnknown?: boolean;
  source: string;
}

export interface Filing {
  form: string;
  filed: string;
  of?: string;
  title?: string;
  /** Numbers of what an 8-K tells of */
  items?: string[];
  url: string;
}

/** A part of the company over the periods of its view; null where no report tells */
export interface SegmentRow {
  /** Its axis and the company's own name: 'S:CloudMember'; with '#2' as it was before it was drawn anew */
  id: string;
  name: string;
  /** Eliminations and what belongs to no part */
  kind?: 'other';
  values: Array<number | null>;
}

export interface SegmentView {
  axis: 'segment' | 'product' | 'region';
  measure: 'revenue' | 'operating' | 'pretax';
  period: 'FQ' | 'FY';
  ends: string[];
  total: Array<number | null>;
  rows: SegmentRow[];
  /** The whole less the parts, where that is more than rounding */
  rest?: Array<number | null>;
  /** Between the period `at` and the one before it the company was divided anew. */
  breaks?: Array<{ at: number; gone: string[]; new: string[] }>;
  /** The filing each period is from; -1 where none divides it */
  from: number[];
  /** The year less its first nine months */
  derived?: boolean[];
}

/** Reply of /api/company/segments. It grows while `left` files are still to be read. */
export interface Segments {
  currency: string;
  left: number;
  refused?: boolean;
  unread?: number;
  single?: boolean;
  filings: Array<{ form: string; of: string; filed: string; url: string }>;
  views: SegmentView[];
  source: string;
}

/** Reply of /api/markets/facts; what is not known is missing. */
export interface MarketFacts {
  /** Of a listed stock; the list has no funds */
  name?: string;
  sector?: string;
  industry?: string;
  /** The S&P index it is in, '500' for the S&P 500 */
  index?: string;
  /** It is in the Nasdaq-100 */
  ndx?: boolean;
  cap?: number;
  /** The price to `eps`, the diluted earnings a share of the four quarters to `epsEnd` */
  pe?: number;
  /** What stands in for it: market value to net income, or the quote source's own ratio; there is no `eps` then */
  peFrom?: 'income' | 'quote';
  /** Why there is no `pe` */
  peWhy?: 'loss' | 'few' | 'unfiled' | 'unsure' | 'reading';
  eps?: number;
  epsEnd?: string;
  at?: number;
}

export interface Coin {
  name: string;
  code: string;
  rank?: number;
  price: number | null;
  cap: number | null;
  diluted: number | null;
  volume: number | null;
  supply: number | null;
  maxSupply: number | null;
  high: number | null;
  highDate?: string;
  low: number | null;
  lowDate?: string;
  updated?: string;
  source: string;
}

/** One figure of a coin's network by the day, UTC; docs/API.md, "/api/company/chain" */
export interface ChainFigure {
  id: string;
  /** Of the newest value */
  date: string;
  value: number;
  /** Of the last 30 days, for what is of a day */
  sum?: number;
  /** Percent, those 30 days to the 30 before; for a state the value to that of 30 days ago */
  change?: number;
  /** One for each day up to `date`, a year at most */
  days: Array<number | null>;
}

export interface Chain {
  code: string;
  /** Of a protocol, not of a network */
  protocol?: boolean;
  figures: ChainFigure[];
  sources: string[];
}

export interface Headline {
  title: string;
  url: string;
  paper?: string;
  /** Seconds */
  time: number;
  source: string;
}

/** What a source knows; `data` is null where there is nothing of the kind for the symbol. */
export interface Known<T> {
  asOf: number;
  data: T | null;
  /** The server does not ask for it. */
  off?: boolean;
}

export interface Corporate {
  status: 'ok' | 'none' | 'unavailable';
  events: CorporateEvent[] | null;
  sources?: string[] | null;
  lacks?: string[];
  asOf?: number;
}

export interface Kinds {
  info: SymbolInfo;
  stats: Stats;
  seasons: Seasons;
  rating: Rating;
  events: Corporate;
  /** Of the future that stands in for the closed market */
  future: FutureMove | null;
  /** The last price of each year, splits taken into account, dividends not */
  closes: Record<string, number>;
  profile: Known<Profile>;
  financials: Known<Financials>;
  statements: Known<Statements>;
  filings: Known<Filing[]>;
  segments: Known<Segments>;
  market: MarketFacts;
  coin: Known<Coin>;
  chain: Known<Chain>;
  options: Known<Overview>;
  news: Known<Headline[]>;
}

const enc = encodeURIComponent;
const MINUTE = 60_000;

/** A refusal is thrown, so that it is asked again in a minute. */
async function known<T>(path: string): Promise<Known<T>> {
  const r = await request<{ status: string; asOf: number; data?: T }>(path);
  if (r.status === 'unavailable') throw new Error('unavailable');
  if (r.status === 'off' && path.startsWith('/api/company/segments')) segmentsOffer.set(false);
  return { asOf: r.asOf, data: r.data ?? null, ...(r.status === 'off' && { off: true }) };
}

/** 404 is an answer: nothing is known. */
const marketFacts = async (symbol: string): Promise<MarketFacts> => {
  try {
    return await request(`/api/markets/facts?symbol=${enc(symbol)}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return {};
    throw e;
  }
};

const yearCloses = async (symbol: string): Promise<Record<string, number>> => {
  const { t, c } = await getBars(symbol, '12M', { limit: 60, adj: 'splits' });
  return Object.fromEntries(t.map((at, i) => [new Date(at * 1000).getUTCFullYear(), c[i]]));
};

const optionsOf = async (symbol: string): Promise<Known<Overview>> => {
  const coin = deribit.on() ? coinOf(symbol) : null;
  const data = coin && (await (await import('../../features/options/data')).overview(coin));
  return { asOf: data?.asOf ?? 0, data };
};

/** How each part is asked for, and after what time again while it is on screen. */
export const PARTS: { [K in keyof Kinds]: { age: number | ((v: Kinds[K]) => number); load(symbol: string, arg: string): Promise<Kinds[K]> } } = {
  info: { age: 60 * MINUTE, load: (s) => getSymbolInfo(s) },
  stats: { age: 5 * MINUTE, load: (s) => request(`/api/stats?symbol=${enc(s)}`) },
  seasons: { age: 60 * MINUTE, load: (s) => request(`/api/stats/seasons?symbol=${enc(s)}`) },
  rating: { age: MINUTE, load: (s, tf) => request(`/api/stats/rating?symbol=${enc(s)}&tf=${enc(tf)}`) },
  profile: { age: 24 * 60 * MINUTE, load: (s) => known(`/api/company/profile?symbol=${enc(s)}`) },
  financials: { age: 60 * MINUTE, load: (s) => known(`/api/company/financials?symbol=${enc(s)}`) },
  statements: { age: 60 * MINUTE, load: (s, period) => known(`/api/company/statements?symbol=${enc(s)}&period=${enc(period)}`) },
  filings: { age: 60 * MINUTE, load: (s) => known(`/api/company/filings?symbol=${enc(s)}`) },
  // Each question also says that somebody still looks: the reports are read for nobody else.
  segments: { age: (v) => (v.data?.left ? 1200 : v.data?.refused ? 10 * MINUTE : 60 * MINUTE), load: (s, all) => known(`/api/company/segments?symbol=${enc(s)}${all && '&all=1'}`) },
  // The filings come in a minute after the server has started, and the ratio with them.
  market: { age: (v) => (v.pe === undefined && (v.peWhy ?? 'reading') === 'reading' ? MINUTE / 3 : 5 * MINUTE), load: marketFacts },
  coin: { age: 10 * MINUTE, load: (s) => known(`/api/company/coin?symbol=${enc(s)}`) },
  chain: { age: 60 * MINUTE, load: (s) => known(`/api/company/chain?symbol=${enc(s)}`) },
  options: { age: 10 * MINUTE, load: optionsOf },
  news: { age: 10 * MINUTE, load: (s, lang) => known(`/api/news?symbol=${enc(s)}&lang=${enc(lang)}`) },
  closes: { age: 60 * MINUTE, load: yearCloses },
  future: { age: MINUTE, load: (_s, arg) => loadFuture(arg) },
  events: { age: 60 * MINUTE, load: (s) => getEvents(s, new AbortController().signal) },
};
