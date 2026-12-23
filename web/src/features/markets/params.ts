/**
 * Columns with a length of one's own: `rsi.21`, and the averages themselves, `sma.50` and `ema.50`, in dollars.
 * (`sma50` without the dot is another column: how far the price is from that average, in percent.)
 */
export const PARAMS = {
  rsi: { least: 2, most: 100, ready: [7, 9, 14, 21, 30], start: 14, kind: 'ratio' },
  sma: { least: 2, most: 200, ready: [5, 10, 20, 50, 100, 200], start: 50, kind: 'price' },
  ema: { least: 2, most: 200, ready: [5, 10, 20, 50, 100, 200], start: 50, kind: 'price' },
} as const;
export type ParamFamily = keyof typeof PARAMS;
export type ParamId = `${ParamFamily}.${number}`;
export const PARAM_FAMILIES = Object.keys(PARAMS) as ParamFamily[];

/** Different ones in one question to the server */
export const MOST_PARAMS = 8;

export function paramOf(id: string): { family: ParamFamily; days: number } | null {
  const m = /^(rsi|sma|ema)\.([1-9]\d{0,2})$/.exec(id);
  if (!m) return null;
  const family = m[1] as ParamFamily;
  const days = Number(m[2]);
  return days >= PARAMS[family].least && days <= PARAMS[family].most ? { family, days } : null;
}
export const isParam = (id: string): id is ParamId => paramOf(id) !== null;

/** The column of a length; an RSI of 14 days is the one that was always there. null when there is none of it. */
export function withDays(family: ParamFamily, days: number): 'rsi' | ParamId | null {
  if (family === 'rsi' && days === PARAMS.rsi.start) return 'rsi';
  const id = `${family}.${days}` as const;
  return isParam(id) ? id : null;
}
/** The length a column has that can have others */
export const lengthOf = (id: string): { family: ParamFamily; days: number } | null => (id === 'rsi' ? { family: 'rsi', days: PARAMS.rsi.start } : paramOf(id));

export const paramName = (id: ParamId): string => id.toUpperCase().replace('.', ' ');
