import { request } from '../../net/api';
import type { Portfolio, Problem, Report } from './types';

export const getReport = (id: string, signal?: AbortSignal): Promise<Report> => request(`/api/portfolios/${encodeURIComponent(id)}/report`, { signal });

/** What is wrong with a portfolio that is not stored; no source is asked. */
export const check = async (data: Portfolio): Promise<Problem[]> => (await request<{ problems: Problem[] }>('/api/portfolios/check', { method: 'POST', body: JSON.stringify({ data }) })).problems;

export interface DayClose {
  /** '' when it is not known */
  price: string;
  on: string;
  why?: 'none' | 'pending' | 'failed' | 'splits' | 'adjusted';
}
/** What a symbol closed at on a day, in the shares of that day */
export const closeOn = (symbol: string, date: string): Promise<DayClose> => request(`/api/portfolios/close?symbol=${encodeURIComponent(symbol)}&date=${date}`);
