import { t } from '../../core/i18n';
import './ratio-messages';
import type { Financials } from './api';

/** The part of a stock's numbers that the price to earnings rests on */
export interface Earnings {
  pe?: number;
  peFrom?: 'income' | 'quote';
  peWhy?: string;
  eps?: number;
  epsEnd?: string;
}

/** 8.98, and 0.1658: two decimals of so little would not give the ratio */
export const epsText = (v: number): string => v.toFixed(Math.abs(v) < 1 ? 4 : 2);

/** The price to earnings at the price `last`: it moves with the price wherever the earnings a share are known. */
export function peAt(e: Earnings, last: number | null | undefined): number | undefined {
  if (e.pe === undefined || e.peFrom !== undefined || !last || !e.eps) return e.pe;
  return last / e.eps;
}

/** What the price to earnings is, of what and from where, or why there is none */
export function peHint(e: Earnings): string {
  const date = e.epsEnd ?? '';
  if (e.pe === undefined) return e.peWhy ? t(`pe.why.${e.peWhy}`) : '';
  if (e.peFrom === 'income') return t('pe.income', { date });
  if (e.peFrom === 'quote') return t('pe.quote');
  return t('pe.about', { eps: epsText(e.eps ?? 0), date });
}

export const epsHint = (e: Earnings): string => t('pe.eps', { date: e.epsEnd ?? '' });

/** Whether the company's filings have been read since, and have a newer quarter than the ratio. */
export const isBehind = (m: Earnings | null | undefined, f: Financials | null | undefined): boolean =>
  m !== undefined && m !== null && !!f?.eps12 && !f.splitsUnknown && f.eps12.date > (m.epsEnd ?? '');
