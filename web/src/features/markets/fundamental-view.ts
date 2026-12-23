import { t } from '../../core/i18n';
import './fundamental-messages';
import { familyOf, inDollars, FUNDAMENTAL_GROUP_IDS, FUNDAMENTAL_GROUPS, isFundamental, ofPeriod, PERIODS, periodOf, type FundamentalId, type Period } from './fundamental';
import type { StockReply, StockRow } from './types';
import { dayText, whenText } from './when';

/** An entry for each figure, in parts: `entry` makes one of its usual period. */
export const reportEntries = <T>(entry: (id: FundamentalId) => T): Array<{ label: string; icon: string; submenu: T[] }> =>
  FUNDAMENTAL_GROUP_IDS.map((g) => ({ label: `mkt.group.${g}`, icon: '', submenu: (FUNDAMENTAL_GROUPS[g] as readonly FundamentalId[]).map(entry) }));

/** 'ROE' without the period */
export const familyName = (id: string): string => t(`mkt.col.${familyOf(id) ?? id}`);
/** 'ROE · 12 m' */
export function fundamentalName(id: string): string {
  const p = periodOf(id);
  return p ? `${familyName(id)} · ${t(`mkt.period.short.${p}`)}` : familyName(id);
}
export const fundamentalAbout = (id: string): string => {
  const p = periodOf(id);
  return [t(`mkt.about.${familyOf(id) ?? id}`), p && t(`mkt.period.about.${p}`)].filter(Boolean).join(' ');
};

/** The periods a figure is a column of, for a list of choices */
export const periodChoices = (id: string): Array<{ period: Period; id: FundamentalId }> =>
  PERIODS.flatMap((period) => {
    const other = ofPeriod(id, period);
    return other ? [{ period, id: other }] : [];
  });
export const periodName = (p: Period): string => t(`mkt.period.${p}`);

/** Where a number is from, or why there is none */
export function fundamentalTip(id: string, r: StockRow): string | undefined {
  if (!isFundamental(id)) return undefined;
  const v = r[id];
  if (id === 'exDays') return v === undefined || !r.ex ? t('mkt.ex.none') : t('mkt.ex.tip', { date: r.ex, n: v });
  if (v === undefined) return t(`mkt.fund.${r.fundWhy && (r.fundWhy !== 'currency' || inDollars(id)) ? r.fundWhy : 'missing'}`);
  if (id.startsWith('div')) return undefined;
  const p = periodOf(id) ?? 't';
  const end = r.ends?.[p];
  return end && t(`mkt.period.tip.${p}`, { date: end });
}

/** 'Jan 2' of the next ex-day */
export const exText = (r: StockRow): string => (r.ex ? dayText(r.ex) : '—');

const n = (v: number): string => v.toLocaleString('en-US');
export function fundamentalText(r: StockReply): string {
  const x = r.fundamentals;
  if (!x) return '';
  return x.stocks === 0 ? `· ${t('mkt.fund.none.yet')}` : `· ${t('mkt.fund', { n: n(x.stocks) })}`;
}

/** A few whose source fails again and again are no reason for a notice: their cells say it. */
const FEW = 10;

/** What is still missing, '' for nothing */
export function fundamentalNotice(r: StockReply): string {
  const x = r.fundamentals;
  if (!x?.left || x.left <= FEW) return '';
  const vars = { n: n(r.count - x.left), left: n(x.left) };
  if (x.next) return t('mkt.fund.refused', { ...vars, time: whenText(x.next) });
  return x.until ? t('mkt.fund.reading.all', { ...vars, time: whenText(x.until) }) : '';
}

