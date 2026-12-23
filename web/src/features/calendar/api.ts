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

export const getEconomic = (from: number, to: number, signal?: AbortSignal, more = ''): Promise<EconomicReply> => request(`/api/calendar/economic?from=${Math.floor(from)}&to=${Math.ceil(to)}${more}`, { signal });
export const getHistory = (key: string, signal?: AbortSignal): Promise<HistoryReply> => request(`/api/calendar/economic/history?key=${encodeURIComponent(key)}`, { signal });
export const getDividends = (from: string, to: string, signal?: AbortSignal): Promise<CalendarState & { list: DividendRow[] }> => request(`/api/calendar/dividends?from=${from}&to=${to}`, { signal });
export const getCompanies = (list: string, signal?: AbortSignal): Promise<CompaniesReply> => request(`/api/calendar/companies${list ? `?list=${encodeURIComponent(list)}` : ''}`, { signal });
