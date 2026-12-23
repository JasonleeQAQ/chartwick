/**
 * A price in another currency, or for another amount of the same goods, is an expression the
 * server works out bar by bar from both markets: `CME:GC*FX:USDJPY/31.1034768` is gold in yen a gram.
 */

/** Pairs the sources have with days and minutes. */
const PAIRS = ['EURUSD', 'GBPUSD', 'AUDUSD', 'NZDUSD', 'USDJPY', 'USDCAD', 'USDCHF', 'USDCNY', 'USDCNH', 'USDHKD', 'EURJPY', 'GBPJPY', 'AUDJPY', 'CADJPY', 'CHFJPY', 'EURGBP', 'EURCHF', 'EURAUD'];
export const CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CNY', 'CNH', 'HKD', 'AUD', 'CAD', 'CHF', 'NZD'];

/** Grams, and litres. */
const MEASURES: ReadonlyArray<Record<string, number>> = [
  { ozt: 31.1034768, g: 1, kg: 1000, lb: 453.59237, t: 1e6 },
  { bbl: 158.987294928, gal: 3.785411784, l: 1, m3: 1000 },
];

/** What one price of a market is for. */
const QUOTED: ReadonlyArray<[market: RegExp, unit: string]> = [
  [/^CME:(GC2!|SI2!|GC|MGC|SI)$/i, 'ozt'],
  [/^CME:(CL2!|M?CL)$/i, 'bbl'],
  [/^INE:sc$/i, 'bbl'],
  [/^SHFE:au$/i, 'g'],
  [/^SHFE:ag$/i, 'kg'],
  [/^(SHFE:(cu|al|ad|zn|pb|ni|sn|ao|ss|rb|hc)|INE:bc)$/i, 't'],
];

interface Step {
  op: '*' | '/';
  pair: string;
}

interface Parts {
  base: string;
  rates: Step[];
  /** Prices of the base are multiplied by it */
  factor: number;
}

function split(symbol: string): Parts | null {
  const m = /^([A-Z0-9_]+:[^*/+()^\s:]+)((?:[*/](?:FX:[A-Z]{6}|\d+(?:\.\d+)?))*)$/i.exec(symbol);
  if (!m) return null;
  const out: Parts = { base: m[1], rates: [], factor: 1 };
  for (const [, op, of] of m[2].matchAll(/([*/])([^*/]+)/g)) {
    if (/^FX:/i.test(of)) out.rates.push({ op: op as Step['op'], pair: of.slice(3).toUpperCase() });
    else out.factor *= op === '*' ? Number(of) : 1 / Number(of);
  }
  return out;
}

const near = (a: number, b: number): boolean => Math.abs(a / b - 1) < 1e-6;
/** Whole where it can be: `*1000`, `/31.1034768`, not `*0.0321507466`. */
function times(factor: number): string {
  if (near(factor, 1)) return '';
  return factor > 1 ? `*${Number(factor.toPrecision(10))}` : `/${Number((1 / factor).toPrecision(10))}`;
}
const join = (p: Parts): string => p.base + p.rates.map((r) => `${r.op}FX:${r.pair}`).join('') + times(p.factor);

const after = (from: string, { op, pair }: Step): string | null => {
  const [a, b] = [pair.slice(0, 3), pair.slice(3)];
  if (op === '*') return from === a ? b : null;
  return from === b ? a : null;
};

const direct = (from: string, to: string): Step | null => {
  if (PAIRS.includes(from + to)) return { op: '*', pair: from + to };
  return PAIRS.includes(to + from) ? { op: '/', pair: to + from } : null;
};

/** How to get from one currency to the other: at once, or by way of the dollar. */
export function route(from: string, to: string): Step[] | null {
  if (from === to) return [];
  const one = direct(from, to);
  if (one) return [one];
  const [a, b] = [direct(from, 'USD'), direct('USD', to)];
  return a && b ? [a, b] : null;
}

/** The currency the market itself trades in; `now` is the one its prices are shown in. */
export function ownCurrency(symbol: string, now: string): string | null {
  const p = split(symbol);
  if (!p || !now) return null;
  let at: string | null = now;
  for (const r of [...p.rates].reverse()) at = at && after(at, { op: r.op === '*' ? '/' : '*', pair: r.pair });
  return at;
}

/** `symbol` with its prices in another currency; null where no pair leads there. */
export function inCurrency(symbol: string, now: string, to: string): string | null {
  const p = split(symbol);
  const own = ownCurrency(symbol, now);
  const rates = own && route(own, to);
  return p && rates ? join({ ...p, rates }) : null;
}

/** What it can be shown in, its own currency first. */
export function currenciesOf(symbol: string, now: string): string[] {
  const own = ownCurrency(symbol, now);
  if (!own) return [];
  const rest = CURRENCIES.filter((x) => x !== own && route(own, x));
  return rest.length > 0 ? [own, ...rest] : [];
}

const measureOf = (base: string): { sizes: Record<string, number>; own: string } | null => {
  const own = QUOTED.find(([market]) => market.test(base))?.[1];
  const sizes = own && MEASURES.find((m) => own in m);
  return own && sizes ? { sizes, own } : null;
};

/** Units the goods can be priced by, and the one they are; null for what is no goods or has another factor. */
export function unitsOf(symbol: string): { list: string[]; own: string; now: string } | null {
  const p = split(symbol);
  const m = p && measureOf(p.base);
  if (!m) return null;
  const now = Object.keys(m.sizes).find((u) => near(m.sizes[u] / m.sizes[m.own], p.factor));
  return now ? { list: Object.keys(m.sizes), own: m.own, now } : null;
}

export function inUnit(symbol: string, unit: string): string | null {
  const p = split(symbol);
  const m = p && measureOf(p.base);
  return m && unit in m.sizes ? join({ ...p, factor: m.sizes[unit] / m.sizes[m.own] }) : null;
}

/** Of a price shown in another currency or by another unit. */
export interface Converted {
  /** Whose prices they are */
  market: string;
  /** Pairs the way there goes by, as symbols */
  pairs: string[];
  /** `JPY`, `CNH/g`, or `g` where only the unit is another */
  text: string;
  /** What a price of the market is multiplied by, with the prices the pairs have now; null while one is not known */
  rate(price: (pair: string) => number | undefined): number | null;
}

/** What a symbol converts, and to what; null for one that is as traded, or an expression of another kind. */
export function converted(symbol: string): Converted | null {
  const p = /[*/]/.test(symbol) ? split(symbol) : null;
  const units = p && unitsOf(symbol);
  const unit = units && units.now !== units.own ? units.now : '';
  if (!p || (p.rates.length === 0 && !unit) || (!unit && !near(p.factor, 1))) return null;
  const last = p.rates.at(-1);
  const currency = !last ? '' : last.op === '*' ? last.pair.slice(3) : last.pair.slice(0, 3);
  return {
    market: p.base,
    pairs: p.rates.map((r) => `FX:${r.pair}`),
    text: [currency, unit && shortUnit(unit)].filter(Boolean).join('/'),
    rate: (price) =>
      p.rates.reduce<number | null>((sum, r) => {
        const at = price(`FX:${r.pair}`);
        return sum === null || !at ? null : r.op === '*' ? sum * at : sum / at;
      }, p.factor),
  };
}

const UNIT: Record<string, string> = { ozt: 'oz', t: 't', l: 'L', m3: 'm³' };
/** A unit as it is written behind a price */
export const shortUnit = (unit: string): string => UNIT[unit] ?? unit;
