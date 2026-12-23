import { getLang } from './i18n';

// ---- Intervals -------------------------------------------------------------

export type IntervalUnit = 's' | 'm' | 'h' | 'D' | 'W' | 'M';

export interface Interval {
  n: number;
  unit: IntervalUnit;
}

/** Longest count per unit the server accepts, and the unit's length in seconds. */
const UNITS: Record<IntervalUnit, { most: number; sec: number }> = {
  s: { most: 59, sec: 1 },
  m: { most: 1440, sec: 60 },
  h: { most: 24, sec: 3600 },
  D: { most: 365, sec: 86_400 },
  W: { most: 52, sec: 604_800 },
  M: { most: 12, sec: 2_592_000 },
};

/** The favourites shown when the user has not chosen any. */
export const DEFAULT_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1D', '1W'] as const;

export const INTERVAL_GROUPS: ReadonlyArray<{ title: string; items: readonly string[] }> = [
  { title: 'time.seconds', items: ['5s', '15s', '30s'] },
  { title: 'time.minutes', items: ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m'] },
  { title: 'time.hours', items: ['1h', '2h', '3h', '4h'] },
  { title: 'time.days', items: ['1D', '3D', '1W', '1M', '3M', '6M', '12M'] },
];

export function readInterval(tf: string): Interval | null {
  const m = /^(\d+)([smhDWM])$/.exec(tf);
  return m ? { n: Number(m[1]), unit: m[2] as IntervalUnit } : null;
}

/**
 * What a person types → canonical name ('45m', '2h', '1D'), or null.
 * Bare digits are minutes; 'm' is minutes and 'M' months; other units ignore case.
 */
export function parseInterval(text: string): string | null {
  const m = /^\s*(\d{0,4})\s*([a-zA-Z]?)\s*$/.exec(text);
  if (!m || (!m[1] && !m[2])) return null;
  let n = m[1] ? Number(m[1]) : 1;
  const raw = m[2];
  if (!m[1] && /[sm]/.test(raw)) return null;
  let unit: IntervalUnit;
  if (raw === '' || raw === 'm') unit = 'm';
  else if (raw === 'M') unit = 'M';
  else if (/s/i.test(raw)) unit = 's';
  else if (/h/i.test(raw)) unit = 'h';
  else if (/d/i.test(raw)) unit = 'D';
  else if (/w/i.test(raw)) unit = 'W';
  else return null;
  if (unit === 's' && n > 0 && n % 60 === 0) {
    n /= 60;
    unit = 'm';
  }
  if (unit === 'm' && n > 0 && n % 60 === 0) {
    n /= 60;
    unit = 'h';
  }
  if (unit === 'h' && n === 24) {
    n = 1;
    unit = 'D';
  }
  if (n < 1 || n > UNITS[unit].most) return null;
  return `${n}${unit}`;
}

/** '10R' → 10: range bars as high as ten ticks. */
export function parseTicks(text: string): number | null {
  const n = Number(/^\s*(\d{1,6})\s*r\s*$/i.exec(text)?.[1] ?? 0);
  return n > 0 ? n : null;
}

/** Nominal length in seconds; a month counts 30 days. */
export function intervalSeconds(tf: string): number {
  const iv = readInterval(tf);
  return iv ? iv.n * UNITS[iv.unit].sec : 86_400;
}

const UNIT_NAMES: Record<IntervalUnit, string> = { s: 'second', m: 'minute', h: 'hour', D: 'day', W: 'week', M: 'month' };

/** '5m' → '5 minutes' */
export function intervalWords(tf: string): string {
  const iv = readInterval(tf);
  return iv ? new Intl.NumberFormat(getLang() === 'zh' ? 'zh-CN' : 'en-US', { style: 'unit', unit: UNIT_NAMES[iv.unit], unitDisplay: 'long' }).format(iv.n) : tf;
}

export const isIntraday = (tf: string): boolean => /[smh]$/.test(tf);

// ---- Time zones ------------------------------------------------------------

/** 'local' is the browser's zone; anything else is an IANA name. */
export type Zone = string;

const zoneFormats = new Map<string, Intl.DateTimeFormat | null>();

function zoneFormat(zone: Zone): Intl.DateTimeFormat | null {
  let f = zoneFormats.get(zone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
    } catch {
      f = null;
    }
    zoneFormats.set(zone, f);
  }
  return f;
}

export const isZone = (zone: string): boolean => zone === 'local' || zoneFormat(zone) !== null;

function exactOffset(zone: Zone, sec: number): number {
  const f = zoneFormat(zone);
  if (!f) return 0;
  const p: Record<string, number> = {};
  for (const { type, value } of f.formatToParts(sec * 1000)) p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 - Math.floor(sec);
}

const SPAN = 14 * 86_400;
const offsetCache = new Map<string, number>();

function cachedOffset(zone: Zone, at: number): number {
  const key = `${zone}|${at}`;
  let v = offsetCache.get(key);
  if (v === undefined) {
    v = exactOffset(zone, at);
    if (offsetCache.size > 20_000) offsetCache.clear();
    offsetCache.set(key, v);
  }
  return v;
}

/** Seconds to add to a Unix time to read that zone's wall clock as if it were UTC. */
export function zoneOffset(zone: Zone, sec: number): number {
  if (zone === 'UTC' || zone === 'Etc/UTC') return 0;
  if (zone === 'local') return -new Date(sec * 1000).getTimezoneOffset() * 60;
  // The offset is constant within most two-week spans; only spans with a clock change look closer.
  const start = Math.floor(sec / SPAN) * SPAN;
  const a = cachedOffset(zone, start);
  if (a === cachedOffset(zone, start + SPAN)) return a;
  return cachedOffset(zone, Math.floor(sec / 900) * 900);
}

// ---- Formatting ------------------------------------------------------------

export type DateStyle = 'iso' | 'dmy' | 'mdy' | 'long';

export interface TimeStyle {
  zone: Zone;
  date?: DateStyle;
  hour12?: boolean;
  /** Day of the week in front of the date */
  weekday?: boolean;
}

const pad = (n: number): string => (n < 10 ? `0${n}` : String(n));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = {
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  zh: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
};

/** Date whose UTC fields read as wall-clock time in the zone. */
export const wallClock = (sec: number, zone: Zone): Date =>
  new Date((sec + zoneOffset(zone, sec)) * 1000);

export const monthName = (month: number): string =>
  getLang() === 'zh' ? `${month + 1}月` : MONTHS[month];

export function formatDate(sec: number, style: TimeStyle): string {
  const d = wallClock(sec, style.zone);
  if (style.weekday && style.date !== 'long') return `${WEEKDAYS[getLang()][d.getUTCDay()]} ${formatDate(sec, { ...style, weekday: false })}`;
  const [y, m, day] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
  switch (style.date) {
    case 'dmy':
      return `${pad(day)}/${pad(m + 1)}/${y}`;
    case 'mdy':
      return `${pad(m + 1)}/${pad(day)}/${y}`;
    case 'long': {
      const lang = getLang();
      const wd = WEEKDAYS[lang][d.getUTCDay()];
      return lang === 'zh'
        ? `${wd} ${y}年${m + 1}月${day}日`
        : `${wd} ${pad(day)} ${MONTHS[m]} '${pad(y % 100)}`;
    }
    default:
      return `${y}-${pad(m + 1)}-${pad(day)}`;
  }
}

export function formatClock(sec: number, style: TimeStyle, seconds = false): string {
  const d = wallClock(sec, style.zone);
  const h = d.getUTCHours();
  const tail = `:${pad(d.getUTCMinutes())}${seconds ? `:${pad(d.getUTCSeconds())}` : ''}`;
  if (!style.hour12) return `${pad(h)}${tail}`;
  return `${h % 12 === 0 ? 12 : h % 12}${tail} ${h < 12 ? 'AM' : 'PM'}`;
}

export function formatDateTime(sec: number, style: TimeStyle, seconds = false): string {
  return `${formatDate(sec, style)} ${formatClock(sec, style, seconds)}`;
}

/** Time or date in the browser's zone, for lists and logs. */
export function formatLocal(sec: number, withTime = true): string {
  return withTime ? formatDateTime(sec, { zone: 'local' }) : formatDate(sec, { zone: 'local' });
}

/**
 * Tick on the time axis. kind is Lightweight Charts' TickMarkType:
 * 0 year, 1 month, 2 day, 3 time, 4 time with seconds.
 */
export function formatTick(sec: number, kind: number, style: TimeStyle): string {
  if (kind >= 3) return formatClock(sec, style, kind === 4);
  const d = wallClock(sec, style.zone);
  if (kind === 0) return String(d.getUTCFullYear());
  if (kind === 1) return monthName(d.getUTCMonth());
  return getLang() === 'zh'
    ? `${d.getUTCMonth() + 1}/${d.getUTCDate()}`
    : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM' read as wall-clock time in the zone → Unix seconds. */
export function parseDateTime(text: string, zone: Zone): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(text.trim());
  if (!m) return null;
  const asUTC = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0)) / 1000;
  if (!Number.isFinite(asUTC)) return null;
  // Two rounds settle the offset around a clock change.
  let sec = asUTC - zoneOffset(zone, asUTC);
  sec = asUTC - zoneOffset(zone, sec);
  return sec;
}

/** Value for an <input type="datetime-local"> in the browser's zone. */
export function toInputDateTime(sec: number): string {
  return formatDateTime(sec, { zone: 'local' }).replace(' ', 'T');
}
