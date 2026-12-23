import { t } from './i18n';

const DASH = '—';

/** 'US:AAPL' → 'AAPL', 'US:AAPL/US:MSFT' → 'AAPL/MSFT' */
export const shortSymbol = (sym: string): string => names.of?.(sym) ?? sym.replace(/[A-Za-z0-9_]+:(?=[^:])/g, '');

/** Says better what an expression is that only shows prices in another currency: `AAPL · JPY`. Set by chart/convert, which is loaded later. */
export const names: { of?(symbol: string): string | null } = {};

/** Decimals that suit a price when the instrument's own precision is unknown. */
export function guessDecimals(v: number): number {
  const abs = Math.abs(v);
  if (abs === 0 || abs >= 1) return 2;
  return abs >= 0.01 ? 4 : 6;
}

const grouped = new Map<number, Intl.NumberFormat>();

/** Price with thousands separators from 1,000 up. */
export function formatPrice(v: number, decimals?: number): string {
  if (!Number.isFinite(v)) return DASH;
  const d = decimals ?? guessDecimals(v);
  if (Math.abs(v) < 1000) return v.toFixed(d);
  let nf = grouped.get(d);
  if (!nf) {
    nf = new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
    grouped.set(d, nf);
  }
  return nf.format(v);
}

/** 110.5 in 1/32 → 110'16 */
export function formatFraction(v: number, parts: number): string {
  if (!Number.isFinite(v)) return DASH;
  const n = Math.round(Math.abs(v) * parts);
  const text = `${formatPrice(Math.floor(n / parts), 0)}'${String(n % parts).padStart(String(parts - 1).length, '0')}`;
  return v < 0 && n > 0 ? `-${text}` : text;
}

/** 0.0123 → '+1.23%' */
export function formatPct(chg: number): string {
  if (!Number.isFinite(chg)) return DASH;
  const pct = chg * 100;
  return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`;
}

export function formatSigned(v: number, decimals?: number): string {
  return `${v > 0 ? '+' : ''}${formatPrice(v, decimals)}`;
}

export function formatVolume(v: number): string {
  if (!Number.isFinite(v) || v === 0) return '0';
  if (v < 0) return `-${formatVolume(-v)}`; // of scripts: net volume, on balance volume
  if (v >= 1e12) return `${(v / 1e12).toFixed(2)}T`;
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return v.toFixed(v < 10 && v % 1 !== 0 ? 2 : 0);
}

/** One line of short names for phones: 'ST · VWAP Stdev Ba… · RSI (off)'. One alone has the room for all of its name. */
export function formatCompactNames(
  items: ReadonlyArray<{ name: string; visible: boolean }>,
): string {
  return items
    .map(({ name, visible }) => {
      const raw = name.trim();
      const label = items.length > 1 && raw.length > 14 ? `${raw.slice(0, 13)}…` : raw;
      return visible ? label : `${label} (${t('common.off')})`;
    })
    .join(' · ');
}
