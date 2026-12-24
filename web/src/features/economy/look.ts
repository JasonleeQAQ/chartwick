import { formatVolume } from '../../core/format';
import { getLang, t } from '../../core/i18n';
import { monthName } from '../../core/time';
import { countryName } from '../calendar/figures';
import { isGroup, type Indicator } from './model';
import './page-messages';

type Unit = Indicator['unit'];
const minus = (s: string): string => s.replace('-', '−');

export function nameOf(code: string): string {
  if (isGroup(code)) return t(`ec.group.${code}`);
  return code.startsWith('x-') ? t(`ec.place.${code.slice(2)}`) : countryName(code);
}
/** What the server calls all central banks together */
export const BANKS = 'Central banks';
export const officeName = (source: string): string => (source === BANKS ? t('ec.source.banks') : source);
export const titleOf = (id: string): string => t(`ec.${id}`);
export const unitOf = (unit: Unit): string => t(`ec.unit.${unit}`);

/** Of the money and the people short, of the rest the digits that say something */
function plain(unit: Unit, v: number): string {
  switch (unit) {
    case 'usd':
    case 'intl':
      return Math.abs(v) < 1e6 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : formatVolume(v);
    case 'people':
      return formatVolume(v);
    case 'percent':
    case 'children':
      return v.toFixed(2);
    default:
      return v.toFixed(1);
  }
}
const tail = (unit: Unit): string => (unit === 'percent' || unit === 'gdp' ? '%' : unit === 'usd' ? ' USD' : unit === 'intl' ? ` ${t('ec.intl')}` : '');

/** The value with its unit, for a sentence; a column has the unit in its heading. */
export const valueText = (unit: Unit, v: number | null): string => (v === null ? '—' : minus(plain(unit, v)) + tail(unit));
export const cellText = (unit: Unit, v: number | null): string => (v === null ? '—' : minus(plain(unit, v)) + (tail(unit) === '%' ? '%' : ''));
export function axisText(unit: Unit, v: number): string {
  const short = Math.abs(v) >= 1e4 ? formatVolume(v).replace(/(\.\d*?)0+(?=[KMBT]|$)/, '$1').replace(/\.(?=[KMBT]|$)/, '') : String(Number(v.toPrecision(6)));
  return minus(short) + (tail(unit) === '%' ? '%' : '');
}

const signed = (v: number, digits: number): string => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(digits)}`;
export function changeText(unit: Unit, v: number | null): string {
  if (v === null) return '—';
  if (unit === 'usd' || unit === 'intl' || unit === 'people') return `${signed(v, Math.abs(v) < 0.1 ? 2 : 1)}%`;
  return unit === 'percent' || unit === 'gdp' ? t('ec.points', { n: signed(v, 2) }) : signed(v, 2);
}

/** 2025, "Q3 2026", "Nov 2026" */
export function periodText(name: string): string {
  const zh = getLang() === 'zh';
  const [y, rest] = name.split('-');
  if (!rest) return zh ? `${y}年` : y;
  if (rest.startsWith('Q')) return zh ? `${y}年${['一', '二', '三', '四'][Number(rest[1]) - 1]}季度` : `${rest} ${y}`;
  return zh ? `${y}年${Number(rest)}月` : `${monthName(Number(rest) - 1)} ${y}`;
}

/** What a step of the colours holds, without the unit */
export function stepText(unit: Unit, breaks: readonly number[], step: number): string {
  const [lo, hi] = [breaks[step - 1], breaks[step]];
  if (lo === undefined && hi === undefined) return '';
  if (lo === undefined) return `< ${axisText(unit, hi)}`;
  return hi === undefined ? `≥ ${axisText(unit, lo)}` : `${axisText(unit, lo)} – ${axisText(unit, hi)}`;
}
