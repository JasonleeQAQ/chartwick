import { getLang, t } from '../../core/i18n';
import { monthName } from '../../core/time';
import type { EconomicEvent } from './api';
import { englishName } from './names';
import './page-messages';

/** What the source's units are worth: it counts in ten thousands and hundred millions. */
const UNITS: ReadonlyArray<readonly [RegExp, number]> = [
  [/^万/, 1e4],
  [/^亿/, 1e8],
];
const NUMBER = /^-?\d+(\.\d+)?$/;

export const numberOf = (text: string | undefined): number | null => (text !== undefined && NUMBER.test(text) ? Number(text) : null);

/** 1.19M, 76K, 62B with three digits that count */
export function shortFigure(v: number): string {
  const size = Math.abs(v);
  const [by, letter] = size >= 1e12 ? [1e12, 'T'] : size >= 1e9 ? [1e9, 'B'] : size >= 1e6 ? [1e6, 'M'] : size >= 1e3 ? [1e3, 'K'] : [1, ''];
  return Number((v / by).toPrecision(size / by >= 100 ? 3 : 4)) + letter;
}

/** A figure as it is written in the language of the page; what is no number stays as it came. */
export function valueText(text: string | undefined, unit = ''): string {
  if (!text) return '';
  const v = numberOf(text);
  if (v === null || unit === '') return text;
  if (unit === '%') return `${text}%`;
  if (getLang() === 'zh') return `${text}${unit}`;
  const scale = UNITS.find(([re]) => re.test(unit))?.[1];
  return scale ? shortFigure(v * scale) : unit === '小时' ? `${text} h` : `${text} ${unit}`;
}

const MONEY: Record<string, string> = { 美元: 'USD', 欧元: 'EUR', 日元: 'JPY', 英镑: 'GBP', 人民币: 'CNY', 加元: 'CAD', 澳元: 'AUD', 纽元: 'NZD', 瑞郎: 'CHF' };

/** What is counted, for the details: "in USD" */
export function unitText(unit = ''): string {
  if (unit === '' || unit === '%') return '';
  if (getLang() === 'zh') return unit;
  const what = unit.replace(/^[万亿]/, '');
  return MONEY[what] ?? ({ 桶: 'barrels', 立方英尺: 'cubic feet', 小时: 'hours' }[what] || '');
}

/** The figure's name in the language of the page. The week's file of the second source is in English. */
export const figureName = (e: Pick<EconomicEvent, 'name'>): string => (getLang() === 'zh' ? e.name : (englishName(e.name) ?? e.name));

/** "Nov 2026", "Q3 2026", "week to Dec 19" */
export function periodText(e: Pick<EconomicEvent, 'of' | 'period'>): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(e.of ?? '');
  if (!m) return '';
  const month = Number(m[2]) - 1;
  const zh = getLang() === 'zh';
  switch (e.period) {
    case 'week':
      return t('cal.week.to', { day: zh ? `${month + 1}月${Number(m[3])}日` : `${monthName(month)} ${Number(m[3])}` });
    case 'quarter':
      return zh ? `${m[1]}年${['一', '二', '三', '四'][Math.floor(month / 3)]}季度` : `Q${Math.floor(month / 3) + 1} ${m[1]}`;
    case 'month':
      return zh ? `${m[1]}年${month + 1}月` : `${monthName(month)} ${m[1]}`;
    default:
      return '';
  }
}

/** What stands beside the name: of what time it is, and whether it is the first or the last word */
export const aboutText = (e: EconomicEvent): string => [periodText(e), e.stage ? t(`cal.stage.${e.stage}`) : ''].filter(Boolean).join(' · ');

/** Above (1), below (-1) or as (0) the forecast; null while one of them is missing */
export function againstForecast(e: Pick<EconomicEvent, 'actual' | 'forecast'>): -1 | 0 | 1 | null {
  const [a, f] = [numberOf(e.actual?.replace(/[%KMBT]$/, '')), numberOf(e.forecast?.replace(/[%KMBT]$/, ''))];
  return a === null || f === null ? null : (Math.sign(a - f) as -1 | 0 | 1);
}

const regions = new Map<string, Intl.DisplayNames | null>();
/** The name of a country; the browser knows them all. */
export function countryName(code: string): string {
  if (code === 'EU') return t('cal.euro');
  if (!/^[A-Z]{2}$/.test(code)) return code || t('cal.country.none');
  const lang = getLang() === 'zh' ? 'zh-CN' : 'en';
  // The long form of Hong Kong is a sentence, the short one of the US is its code.
  const style = lang === 'en' && code !== 'HK' ? 'long' : 'short';
  let names = regions.get(lang + style);
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames([lang], { type: 'region', style });
    } catch {
      names = null;
    }
    regions.set(lang + style, names);
  }
  return names?.of(code) ?? code;
}

/** Dollars for each share: cents at least, 1.40 and 0.2625 */
export const perShare = (v: number, most = 4): string => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: most, useGrouping: false });

/** What an alert about it says */
export const reminderOf = (e: EconomicEvent): { at: number; name: string; text?: string } => ({
  at: e.at,
  name: `${countryName(e.country)} · ${figureName(e)}`,
  text: [e.forecast && `${t('cal.col.forecast')} ${valueText(e.forecast, e.unit)}`, e.previous && `${t('cal.col.previous')} ${valueText(e.revised ?? e.previous, e.unit)}`].filter(Boolean).join(' · ') || undefined,
});
