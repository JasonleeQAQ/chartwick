import { parseInterval, zoneOffset, type Zone } from './time';
import { plainText } from './typed';

// What is typed or chosen, apart from time.ts, which is loaded before the first picture.

export const INTERVAL_GROUPS: ReadonlyArray<{ title: string; items: readonly string[] }> = [
  { title: 'time.seconds', items: ['1s', '5s', '10s', '15s', '30s', '45s'] },
  { title: 'time.minutes', items: ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m'] },
  { title: 'time.hours', items: ['1h', '2h', '3h', '4h'] },
  { title: 'time.days', items: ['1D', '3D', '1W', '1M', '3M', '6M', '12M'] },
];

const UNITS: ReadonlyArray<readonly [RegExp, string]> = [[/分钟?/, 'm'], [/小?时/, 'h'], [/[天日]/, 'D'], [/周/, 'W'], [/个?月/, 'M'], [/秒钟?/, 's']];

/** '5分钟' or '４ｈ' as it would be typed in English, for `parseInterval`. */
export function intervalText(text: string): string {
  const plain = plainText(text).trim();
  const unit = UNITS.find(([re]) => re.test(plain));
  return unit ? plain.replace(unit[0], unit[1]).replace(/线$/, '') : plain;
}

/** Digits that are a stock of Hong Kong, China, Tokyo or Seoul and no interval: 0700, 9988, 600519, 700.HK. */
export function stockCode(text: string): string | null {
  const code = plainText(text).trim();
  return /^(0\d{3,5}|\d{5,6}|\d{1,6}\.[a-z]{1,2})$/i.test(code) || (/^\d{4}$/.test(code) && !parseInterval(code)) ? code : null;
}

/** '10R' → 10: range bars as high as ten ticks. */
export function parseTicks(text: string): number | null {
  const n = Number(/^\s*(\d{1,6})\s*r\s*$/i.exec(text)?.[1] ?? 0);
  return n > 0 ? n : null;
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
