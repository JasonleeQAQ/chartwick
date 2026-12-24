/** What an option is worth by Black, Scholes and Merton, and what several together make. */

/** Of one position, on the page and in a drawing alike: one goes over into the other. */
export const MOST_LEGS = 8;

export type Side = 1 | -1;
export type Kind = 'call' | 'put';

export interface Terms {
  /** Price of what the option is on; for an option priced by its forward that one, with rate and paid 0 */
  spot: number;
  /** Until the expiry */
  years: number;
  /** Volatility a year, 0.5 for 50 % */
  vol: number;
  /** Interest and dividends a year, 0.04 for 4 % */
  rate: number;
  paid: number;
}

export interface Greeks {
  delta: number;
  gamma: number;
  /** For a hundredth of volatility */
  vega: number;
  /** In a day */
  theta: number;
  /** For a hundredth of interest */
  rho: number;
}

const density = (x: number): number => Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);

/** The normal distribution to the last digits, by Hart's fractions as Graeme West wrote them down. */
export function cdf(x: number): number {
  const a = Math.abs(x);
  if (a > 37) return x > 0 ? 1 : 0;
  const e = Math.exp((-a * a) / 2);
  let tail: number;
  if (a < 7.07106781186547) {
    const up = [3.52624965998911e-2, 0.700383064443688, 6.37396220353165, 33.912866078383, 112.079291497871, 221.213596169931, 220.206867912376];
    const down = [8.83883476483184e-2, 1.75566716318264, 16.064177579207, 86.7807322029461, 296.564248779674, 637.333633378831, 793.826512519948, 440.413735824752];
    const at = (list: number[]): number => list.reduce((s, c) => s * a + c, 0);
    tail = (e * at(up)) / at(down);
  } else tail = e / (a + 1 / (a + 2 / (a + 3 / (a + 4 / (a + 0.65))))) / 2.506628274631;
  return x > 0 ? 1 - tail : tail;
}

const signOf = (kind: Kind): Side => (kind === 'call' ? 1 : -1);
/** Neither time nor doubt is left: only what exercising it brings. */
const isOver = (m: Terms): boolean => !(m.years > 0 && m.vol > 0 && m.spot > 0);

export function valueOf(kind: Kind, strike: number, m: Terms): number {
  const s = signOf(kind);
  if (isOver(m)) return Math.max(0, s * (m.spot * Math.exp(-m.paid * Math.max(0, m.years)) - strike * Math.exp(-m.rate * Math.max(0, m.years))));
  const width = m.vol * Math.sqrt(m.years);
  const d1 = (Math.log(m.spot / strike) + (m.rate - m.paid) * m.years) / width + width / 2;
  return s * (m.spot * Math.exp(-m.paid * m.years) * cdf(s * d1) - strike * Math.exp(-m.rate * m.years) * cdf(s * (d1 - width)));
}

export function greeksOf(kind: Kind, strike: number, m: Terms): Greeks {
  const s = signOf(kind);
  if (isOver(m)) return { delta: s * (m.spot - strike) > 0 ? s : 0, gamma: 0, vega: 0, theta: 0, rho: 0 };
  const root = Math.sqrt(m.years);
  const width = m.vol * root;
  const d1 = (Math.log(m.spot / strike) + (m.rate - m.paid) * m.years) / width + width / 2;
  const spot = m.spot * Math.exp(-m.paid * m.years);
  const due = strike * Math.exp(-m.rate * m.years) * cdf(s * (d1 - width));
  return {
    delta: s * Math.exp(-m.paid * m.years) * cdf(s * d1),
    gamma: (Math.exp(-m.paid * m.years) * density(d1)) / (m.spot * width),
    vega: (spot * density(d1) * root) / 100,
    theta: ((-spot * density(d1) * m.vol) / (2 * root) - s * m.rate * due + s * m.paid * spot * cdf(s * d1)) / 365,
    rho: (s * m.years * due) / 100,
  };
}

/** The volatility at which the option is worth `price`; null when none is: below what exercising brings, or above the thing itself. */
export function volOf(kind: Kind, strike: number, price: number, m: Omit<Terms, 'vol'>): number | null {
  if (!(m.years > 0 && m.spot > 0 && price > 0)) return null;
  let [lo, hi] = [1e-4, 10];
  const at = (vol: number): number => valueOf(kind, strike, { ...m, vol }) - price;
  if (at(lo) > 0 || at(hi) < 0) return null;
  for (let i = 0; i < 80 && hi - lo > 1e-9; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid) > 0) hi = mid;
    else lo = mid;
  }
  const vol = (lo + hi) / 2;
  // Deep in the money the price tells nothing of the volatility.
  return vol < 2e-4 ? null : vol;
}

/** Volatility a year of past closes, of the last `days` changes; null when there are too few. */
export function pastVol(closes: readonly number[], days: number, daysAYear: number): number | null {
  const part = closes.slice(-days - 1).filter((c) => c > 0);
  if (part.length < 11) return null;
  const moves = part.slice(1).map((c, i) => Math.log(c / part[i]));
  const mean = moves.reduce((a, b) => a + b, 0) / moves.length;
  return Math.sqrt((moves.reduce((a, b) => a + (b - mean) ** 2, 0) / (moves.length - 1)) * daysAYear);
}

/** Where a premium comes from: the user typed it, the model made it, or an exchange had it */
export type From = 'typed' | 'estimate' | 'quote';

export interface Leg {
  kind: Kind | 'asset';
  side: Side;
  /** Contracts */
  count: number;
  /** 0 for the asset itself */
  strike: number;
  /** Day, "" for the asset */
  expiry: string;
  /** Of one unit; for the asset the price paid */
  premium: number;
  from: From;
}

export interface World {
  spot: number;
  vol: number;
  rate: number;
  paid: number;
  /** Units of a contract */
  size: number;
  /** Milliseconds */
  now: number;
  endOf(expiry: string): number;
}

const YEAR = 365 * 86_400_000;

/** The volatility a leg is valued with later: that of its premium, so that nothing is won or lost at the start. */
export const legVol = (l: Leg, w: World): number =>
  l.kind === 'asset' ? 0 : (volOf(l.kind, l.strike, l.premium, { spot: w.spot, years: (w.endOf(l.expiry) - w.now) / YEAR, rate: w.rate, paid: w.paid }) ?? w.vol);

/** A premium as it stands in its field: to the cent, small ones finer. The price of the thing itself keeps every digit. */
export const premiumText = (l: Pick<Leg, 'kind' | 'premium'>): string => String(l.kind === 'asset' ? Number(l.premium.toPrecision(12)) : Number(l.premium.toFixed(l.premium < 10 ? 4 : 2)));

/** What the model says a leg costs now. */
export const estimateOf = (l: Leg, w: World): number =>
  l.kind === 'asset' ? w.spot : valueOf(l.kind, l.strike, { spot: w.spot, years: (w.endOf(l.expiry) - w.now) / YEAR, vol: w.vol, rate: w.rate, paid: w.paid });

export interface Position {
  /** Won or lost at a price and a time; `more` is added to all volatilities. */
  at(spot: number, time: number, more?: number): number;
  greeks(spot: number, time: number, more?: number): Greeks;
  /** The first expiry in milliseconds, or now without options */
  end: number;
  /** Paid (above 0) or taken in at the start, without the asset itself */
  cost: number;
}

export function position(legs: readonly Leg[], w: World): Position {
  const known = legs.map((l) => ({ l, vol: legVol(l, w), end: l.kind === 'asset' ? Infinity : w.endOf(l.expiry), many: l.side * l.count * w.size }));
  const ends = known.map((x) => x.end).filter(Number.isFinite);
  const terms = (x: (typeof known)[number], spot: number, time: number, more: number): Terms => ({ spot, years: Math.max(0, x.end - time) / YEAR, vol: Math.max(0.001, x.vol + more), rate: w.rate, paid: w.paid });
  return {
    end: ends.length ? Math.max(w.now, Math.min(...ends)) : w.now,
    cost: known.reduce((s, x) => (x.l.kind === 'asset' ? s : s + x.many * x.l.premium), 0),
    at: (spot, time, more = 0) => known.reduce((s, x) => s + x.many * ((x.l.kind === 'asset' ? spot : valueOf(x.l.kind, x.l.strike, terms(x, spot, time, more))) - x.l.premium), 0),
    greeks: (spot, time, more = 0) => {
      const sum: Greeks = { delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0 };
      for (const x of known) {
        if (x.l.kind === 'asset') sum.delta += x.many;
        else for (const [k, v] of Object.entries(greeksOf(x.l.kind, x.l.strike, terms(x, spot, time, more))) as Array<[keyof Greeks, number]>) sum[k] += x.many * v;
      }
      return sum;
    },
  };
}

export interface Outcome {
  /** Null: without limit */
  most: number | null;
  least: number | null;
  /** Prices at which nothing is won or lost */
  even: number[];
}

/** The best, the worst and the turning points at the first expiry. */
export function outcome(legs: readonly Leg[], p: Position, w: World): Outcome {
  const strikes = legs.filter((l) => l.kind !== 'asset').map((l) => l.strike);
  const top = Math.max(w.spot, ...strikes, ...legs.map((l) => l.premium)) * 4;
  const later = legs.some((l) => l.kind !== 'asset' && w.endOf(l.expiry) > p.end);
  const steps = later ? 1200 : 0;
  const grid = [0, ...strikes, w.spot, top, ...Array.from({ length: steps }, (_, i) => ((i + 1) / steps) * top)].sort((a, b) => a - b).filter((x, i, l) => i === 0 || x > l[i - 1]);
  const f = (s: number): number => p.at(s, p.end);
  const values = grid.map(f);
  // Far up a call moves as the thing itself does, whenever it ends.
  const slope = legs.reduce((s, l) => s + (l.kind === 'put' ? 0 : l.side * l.count), 0);
  const even: number[] = [];
  const small = 1e-9 * Math.max(1, ...values.map(Math.abs));
  const cross = (lo: number, hi: number): number => {
    let [a, b] = [lo, hi];
    const up = f(hi) > 0;
    for (let i = 0; i < 100 && b - a > 1e-10 * top; i++) {
      const mid = (a + b) / 2;
      if (f(mid) > 0 === up) b = mid;
      else a = mid;
    }
    return (a + b) / 2;
  };
  for (let i = 1; i < grid.length; i++) {
    const [a, b] = [values[i - 1], values[i]];
    if ((a < -small && b > small) || (a > small && b < -small)) even.push(cross(grid[i - 1], grid[i]));
    // It touches zero at a corner, or a flat part begins or ends there.
    else if (Math.abs(b) <= small && (Math.abs(a) > small || (i + 1 < grid.length && Math.abs(values[i + 1]) > small)) && i + 1 < grid.length) even.push(grid[i]);
  }
  const last = values[values.length - 1];
  const beyond = Math.abs(slope) > 1e-12 && Math.sign(last) !== Math.sign(slope) && Math.abs(last) > small ? top + Math.abs(last / (slope * w.size)) : null;
  if (beyond !== null) even.push(beyond);
  return { most: slope > 1e-12 ? null : Math.max(...values), least: slope < -1e-12 ? null : Math.min(...values), even };
}

/** How likely something is won at the first expiry if the price moves as the model says, with the volatility `vol`; null when nothing is left to chance. */
export function chanceOf(p: Position, o: Outcome, w: World, vol = w.vol): number | null {
  const years = (p.end - w.now) / YEAR;
  if (!(years > 0 && vol > 0 && w.spot > 0)) return null;
  const width = vol * Math.sqrt(years);
  const below = (x: number): number => (x <= 0 ? 0 : cdf((Math.log(x / w.spot) - (w.rate - w.paid) * years) / width + width / 2));
  const edges = [0, ...[...o.even].filter((x) => x > 0).sort((a, b) => a - b)];
  const small = 1e-9 * Math.max(1, Math.abs(p.at(w.spot, p.end)));
  return edges.reduce((sum, from, i) => {
    const to = edges[i + 1];
    // Between two turning points it is the same side everywhere.
    const inside = to === undefined ? Math.max(from * 2, w.spot * 2) : (from + to) / 2;
    return p.at(inside, p.end) > small ? sum + (to === undefined ? 1 : below(to)) - below(from) : sum;
  }, 0);
}

export const PLANS = ['longCall', 'longPut', 'covered', 'protected', 'bullCall', 'bearPut', 'straddle', 'strangle', 'condor', 'butterfly', 'calendar'] as const;
export type PlanId = (typeof PLANS)[number];

/** A round distance between strikes, some 2.5 % of the price */
export function stepOf(spot: number): number {
  const raw = spot * 0.025;
  const ten = 10 ** Math.floor(Math.log10(raw));
  return Number((([1, 2, 2.5, 5, 10].find((k) => k * ten >= raw * 0.8) ?? 10) * ten).toPrecision(6));
}

/** The legs of a known plan around the price: [what, side, steps from the money, contracts, the later expiry] */
const SHAPES: Record<PlanId, Array<[Leg['kind'], Side, number, number?, boolean?]>> = {
  longCall: [['call', 1, 0]],
  longPut: [['put', 1, 0]],
  covered: [['asset', 1, 0], ['call', -1, 2]],
  protected: [['asset', 1, 0], ['put', 1, -2]],
  bullCall: [['call', 1, 0], ['call', -1, 2]],
  bearPut: [['put', 1, 0], ['put', -1, -2]],
  straddle: [['call', 1, 0], ['put', 1, 0]],
  strangle: [['put', 1, -2], ['call', 1, 2]],
  condor: [['put', 1, -4], ['put', -1, -2], ['call', -1, 2], ['call', 1, 4]],
  butterfly: [['call', 1, -2], ['call', -1, 0, 2], ['call', 1, 2]],
  calendar: [['call', -1, 0], ['call', 1, 0, 1, true]],
};

/** Legs without premiums yet; `strikes` are those that are traded, none for any. */
export function planned(id: PlanId, spot: number, near: string, far: string, strikesOf: (expiry: string) => readonly number[] = () => []): Leg[] {
  const step = stepOf(spot);
  return SHAPES[id].map(([kind, side, away, count = 1, later]) => {
    const expiry = kind === 'asset' ? '' : later ? far : near;
    const wish = (Math.round(spot / step) + away) * step;
    const list = strikesOf(expiry);
    const strike = kind === 'asset' ? 0 : list.length ? list.reduce((a, b) => (Math.abs(b - wish) < Math.abs(a - wish) ? b : a)) : Number(wish.toPrecision(10));
    return { kind, side, count, strike, expiry, premium: 0, from: 'estimate' };
  });
}
