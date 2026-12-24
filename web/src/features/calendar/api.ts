import { request } from '../../net/api';
import type { CorporateEvent } from '../../chart/events/source';

/** Replies of /api/calendar/…; docs/API.md, "Calendars". Texts are from outside. */
export interface CalendarState {
  state: 'ok' | 'unavailable';
  /** Unix seconds, when the source is asked again */
  next?: number;
  /** Newer ones are on their way */
  more?: boolean;
  asOf: number;
}

export const TOPICS = ['rates', 'prices', 'jobs', 'growth', 'business', 'consumer', 'housing', 'trade', 'energy', 'money', 'other'] as const;
export type Topic = (typeof TOPICS)[number];

export interface EconomicEvent {
  id: string;
  at: number;
  country: string;
  key?: string;
  title: string;
  name: string;
  period?: 'week' | 'month' | 'quarter';
  of?: string;
  stage?: 'first' | 'second' | 'final';
  level: number;
  topic: Topic;
  unit?: string;
  actual?: string;
  forecast?: string;
  previous?: string;
  revised?: string;
}

export interface EconomicReply extends CalendarState {
  source: string;
  events: EconomicEvent[];
}

export interface HistoryReply extends CalendarState {
  key: string;
  values: Array<Pick<EconomicEvent, 'at' | 'of' | 'stage' | 'forecast' | 'previous' | 'revised'> & { actual: string }>;
  missing?: number;
}

export interface DividendRow {
  symbol: string;
  name: string;
  ex: string;
  record?: string;
  paid?: string;
  declared?: string;
  amount?: number;
  currency?: string;
  yearly?: number;
  special?: boolean;
  company?: string;
  price?: number;
  cap?: number;
}

export interface CompanyRow {
  symbol: string;
  asOf: number;
  reports?: CorporateEvent[];
  next?: { date: string; guessed?: boolean; forecast?: number };
  splits?: CorporateEvent[];
}

export interface Brief {
  name?: string;
  price?: number;
  cap?: number;
}

export interface CompaniesReply extends CalendarState {
  companies: CompanyRow[];
  total: number;
  left?: number;
  names?: Record<string, Brief>;
}

/** Only what the exchange announced; the date is the first day with the new shares. */
export interface AnnouncedSplit {
  symbol: string;
  name: string;
  date: string;
  /** "1:8" is one new share for eight */
  ratio?: string;
  /** Its code from then on, when that changes too */
  to?: string;
  notice: string;
  link: string;
}

export interface AnnouncedReply extends CalendarState {
  /** Unix seconds: earlier announcements are not known */
  since?: number;
  list: AnnouncedSplit[];
  names?: Record<string, Brief>;
}

export interface Listing {
  symbol: string;
  name: string;
  date: string;
  exchange?: string;
  kind?: 'unit' | 'receipt';
  /** It was sold at */
  price?: number;
  shares?: number;
  /** Percent, the first close against the price it was sold at */
  first?: number;
  /** There to buy another company */
  shell?: boolean;
}

export interface ListingsReply extends CalendarState {
  list: Listing[];
  cut?: boolean;
  names?: Record<string, Brief>;
}

/** What analysts expect, as of a day */
export interface Outlook {
  date: string;
  low: number;
  mean: number;
  high: number;
  currency?: string;
  /** 5 is a strong buy, 1 a strong sell */
  rating?: number;
}

export interface ForecastsReply extends CalendarState {
  /** The oldest point first */
  list: Array<{ symbol: string; asOf: number; points: Outlook[] }>;
  total: number;
  left?: number;
  names?: Record<string, Brief>;
}

export const getEconomic = (from: number, to: number, signal?: AbortSignal, more = ''): Promise<EconomicReply> => request(`/api/calendar/economic?from=${Math.floor(from)}&to=${Math.ceil(to)}${more}`, { signal });
export const getHistory = (key: string, signal?: AbortSignal): Promise<HistoryReply> => request(`/api/calendar/economic/history?key=${encodeURIComponent(key)}`, { signal });
export const getDividends = (from: string, to: string, signal?: AbortSignal): Promise<CalendarState & { list: DividendRow[] }> => request(`/api/calendar/dividends?from=${from}&to=${to}`, { signal });
export const getCompanies = (list: string, signal?: AbortSignal): Promise<CompaniesReply> => request(`/api/calendar/companies${list ? `?list=${encodeURIComponent(list)}` : ''}`, { signal });
export const getAnnounced = (signal?: AbortSignal): Promise<AnnouncedReply> => request('/api/calendar/splits', { signal });
export const getListings = (from: string, to: string, signal?: AbortSignal): Promise<ListingsReply> => request(`/api/calendar/listings?from=${from}&to=${to}`, { signal });
export const getForecasts = (list: string, signal?: AbortSignal): Promise<ForecastsReply> => request(`/api/calendar/forecasts${list ? `?list=${encodeURIComponent(list)}` : ''}`, { signal });
