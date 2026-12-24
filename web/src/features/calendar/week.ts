import { getLang } from '../../core/i18n';
import { monthName, wallClock, type Zone } from '../../core/time';
import { parseDateTime } from '../../core/time-input';

const DAY = 86_400_000;

/** Dates are YYYY-MM-DD; counting goes in UTC so that no clock change is in the way. */
export const addDays = (date: string, n: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const mondayOf = (date: string): string => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
export const isDate = (text: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`));

/** The date at a time in a zone */
export const dateAt = (sec: number, zone: Zone): string => wallClock(sec, zone).toISOString().slice(0, 10);
/** Midnight that begins a date in a zone, Unix seconds */
export const startOf = (date: string, zone: Zone): number => parseDateTime(date, zone) ?? Date.parse(`${date}T00:00:00Z`) / 1000;

/** "Dec 14 – 20, 2026", "2026年12月14日 – 20日" */
export function weekText(monday: string): string {
  const [a, b] = [monday, addDays(monday, 6)].map((d) => d.split('-').map(Number));
  if (getLang() === 'zh') return `${a[0]}年${a[1]}月${a[2]}日 – ${b[0] !== a[0] ? `${b[0]}年` : ''}${b[1] !== a[1] ? `${b[1]}月` : ''}${b[2]}日`;
  const [m, n] = [monthName(a[1] - 1), monthName(b[1] - 1)];
  return `${m} ${a[2]}${a[0] !== b[0] ? `, ${a[0]}` : ''} – ${m === n ? '' : `${n} `}${b[2]}, ${b[0]}`;
}

const DAYS = { en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], zh: ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] };
/** "Wednesday, Dec 16", "12月16日 星期三"; with the year when it is another than this one's */
export function dayText(date: string, thisYear?: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  const name = DAYS[getLang()][d.getUTCDay()];
  return getLang() === 'zh' ? `${dateText(date, thisYear)} ${name}` : `${name}, ${dateText(date, thisYear)}`;
}

/** "Wed 16", "周三 16" */
export function shortDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${getLang() === 'zh' ? `周${'日一二三四五六'[d.getUTCDay()]}` : DAYS.en[d.getUTCDay()].slice(0, 3)} ${d.getUTCDate()}`;
}

/** "Dec 16", "12月16日"; with the year when it is another than this one's */
export function dateText(date: string | undefined, thisYear?: number): string {
  if (!date || !isDate(date)) return '';
  const [y, m, d] = date.split('-').map(Number);
  const far = thisYear !== undefined && y !== thisYear;
  return getLang() === 'zh' ? `${far ? `${y}年` : ''}${m}月${d}日` : `${monthName(m - 1)} ${d}${far ? `, ${y}` : ''}`;
}

/** "Dec 2026", "2026年12月", of a date or a month */
export function monthText(date: string): string {
  const [y, m] = date.split('-').map(Number);
  return getLang() === 'zh' ? `${y}年${m}月` : `${monthName(m - 1)} ${y}`;
}
