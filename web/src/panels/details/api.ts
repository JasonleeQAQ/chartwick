import { getEvents, type CorporateEvent } from '../../chart/events/source';
import { ApiError, getSymbolInfo, request } from '../../net/api';
import type { SymbolInfo } from '../../net/types';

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

/** Reply of /api/markets/facts; what is not known is missing. */
export interface MarketFacts {
  /** Of a listed stock; the list has no funds */
  name?: string;
  sector?: string;
  industry?: string;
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
  profile: Known<Profile>;
  financials: Known<Financials>;
  statements: Known<Statements>;
  filings: Known<Filing[]>;
  market: MarketFacts;
  coin: Known<Coin>;
  news: Known<Headline[]>;
}

const enc = encodeURIComponent;
const MINUTE = 60_000;

/** A refusal is thrown, so that it is asked again in a minute. */
async function known<T>(path: string): Promise<Known<T>> {
  const r = await request<{ status: string; asOf: number; data?: T }>(path);
  if (r.status === 'unavailable') throw new Error('unavailable');
  return { asOf: r.asOf, data: r.data ?? null };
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
  // The filings come in a minute after the server has started, and the ratio with them.
  market: { age: (v) => (v.pe === undefined && (v.peWhy ?? 'reading') === 'reading' ? MINUTE / 3 : 5 * MINUTE), load: marketFacts },
  coin: { age: 10 * MINUTE, load: (s) => known(`/api/company/coin?symbol=${enc(s)}`) },
  news: { age: 10 * MINUTE, load: (s, lang) => known(`/api/news?symbol=${enc(s)}&lang=${enc(lang)}`) },
  events: { age: 60 * MINUTE, load: (s) => getEvents(s, new AbortController().signal) },
};
