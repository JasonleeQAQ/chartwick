import { formatPrice, guessDecimals } from '../../core/format';

export const DASH = '—';
type Num = number | null | undefined;

const missing = (v: Num): v is null | undefined => v === null || v === undefined || !Number.isFinite(v);
/** A minus sign as wide as the plus, so that columns line up */
const minus = (s: string): string => s.replace('-', '−');

/** An amount of the account's currency, without its name. */
export function money(v: Num, signed = false): string {
  if (missing(v)) return DASH;
  const text = formatPrice(v, v !== 0 && Math.abs(v) < 0.01 ? guessDecimals(v) : 2);
  return `${signed && v > 0 ? '+' : ''}${minus(text)}`;
}

export function percent(v: Num, signed = false): string {
  if (missing(v)) return DASH;
  return `${signed && v > 0 ? '+' : ''}${minus(formatPrice(v, 2))}%`;
}

/** Rounded to nothing there is no minus: 0.00, not −0.00 */
const rounded = (v: number, digits: number): string => minus(formatPrice(v, digits).replace(/^-(?=[0.,]*$)/, ''));

/** A ratio or an average */
export const ratio = (v: Num, digits = 3): string => (missing(v) ? DASH : rounded(v, digits));

export const count = (v: Num): string => (missing(v) ? DASH : rounded(v, 0));

/** A quantity or a price as exact as it is, without the noise of the last digits */
export function plain(v: Num): string {
  if (missing(v)) return DASH;
  const n = Number(v.toPrecision(10));
  return minus(n.toLocaleString('en-US', { maximumFractionDigits: 8 }));
}

export const tone = (v: Num): '' | 'up' | 'down' => (missing(v) || v === 0 ? '' : v > 0 ? 'up' : 'down');

/** Round steps for an axis from lo to hi, at most `most` of them. */
export function niceTicks(lo: number, hi: number, most: number): number[] {
  const span = hi - lo;
  if (!(span > 0) || most < 1) return Number.isFinite(lo) ? [lo] : [];
  const raw = span / most;
  const ten = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((k) => k * ten >= raw * 0.999999) ?? 10) * ten;
  const out: number[] = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + step * 1e-9; k++) out.push(Number((k * step).toPrecision(12)));
  return out;
}

/** Short amounts for an axis: 12.5K, 3M */
export function compact(v: number): string {
  const a = Math.abs(v);
  const cut = (n: number, unit: string): string => minus(`${Number(n.toFixed(2))}${unit}`);
  if (a >= 1e9) return cut(v / 1e9, 'B');
  if (a >= 1e6) return cut(v / 1e6, 'M');
  if (a >= 1e4) return cut(v / 1e3, 'K');
  return minus(String(Number(v.toPrecision(6))));
}
