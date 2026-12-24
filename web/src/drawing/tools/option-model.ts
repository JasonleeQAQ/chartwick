import { estimateOf, MOST_LEGS, outcome, planned, PLANS, position, stepOf, type Kind, type Leg, type Outcome, type PlanId, type Position, type Side, type World } from '../../features/options/model';
import type { Bills } from '../../features/options/bills';
import { marketOf } from '../trading-days';
import type { GeoCtx } from '../context';
import type { Anchor, Drawing } from '../model';
import { styleOf, type Style } from '../registry';
import { daysOf, typedVol, volAt, type Vol } from '../volatility';

export interface OptionStyle extends Style {
  /** Profit and loss */
  targetColor: string;
  stopColor: string;
  opacity: number;
  /** Changes of the realised volatility */
  volBars: number;
  /** Percent a year */
  rate: number;
  paid: number;
  /** Units of a contract, 0 for the usual number */
  size: number;
  /** Height of the picture in standard deviations */
  reach: number;
  labels: 'full' | 'compact' | 'none';
  showPrices: boolean;
}

/** What is stored of a leg besides its strike and expiry, which are the point with the next number. */
export interface OwnLeg {
  kind: Kind | 'asset';
  side: Side;
  count: number;
  /** Typed; without it the model's */
  premium?: number;
}
export interface OptionData {
  legs: OwnLeg[];
  /** Typed, in percent */
  vol?: number;
  /** What US Treasury bills yielded when it was drawn; without it the typed interest of the style counts, as before 0.10 */
  bills?: Bills;
}

const YEAR = 365 * 86_400;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const within = (v: unknown, least: number, most: number): v is number => typeof v === 'number' && v >= least && v <= most;

/** The stored legs, one for each point after the first, whatever is damaged. */
export function dataOf(d: Drawing): OptionData {
  const raw = Array.isArray(d.data?.legs) ? (d.data.legs as unknown[]) : [];
  const legs = d.points.slice(1, MOST_LEGS + 1).map((_, i): OwnLeg => {
    const l = isObj(raw[i]) ? raw[i] : {};
    return {
      kind: l.kind === 'put' || l.kind === 'asset' ? l.kind : 'call',
      side: l.side === -1 ? -1 : 1,
      count: within(l.count, 0.001, 1e6) ? l.count : 1,
      ...(within(l.premium, 0, 1e9) ? { premium: l.premium } : {}),
    };
  });
  // Shares alone have no expiry and are no option.
  if (legs.length > 0 && legs.every((l) => l.kind === 'asset')) legs[0].kind = 'call';
  const vol = typedVol(d.data?.vol);
  const b = d.data?.bills;
  const bills = isObj(b) && within(b.value, -100, 100) && typeof b.day === 'string' ? { value: b.value, day: b.day.slice(0, 10) } : undefined;
  return { legs, ...(vol === undefined ? {} : { vol }), ...(bills && { bills }) };
}

/** Strikes as they are usually listed: 1 at 500, 5 at 5,000. */
export function strikeStep(price: number): number {
  if (!(price > 0)) return 1;
  const ten = 10 ** Math.floor(Math.log10(price));
  if (price >= 5 && price < 25) return 0.5;
  return Number((ten / (price >= 1000 ? 200 : 100)).toPrecision(3));
}
export const strikeNear = (price: number): number => {
  const step = strikeStep(price);
  return Number(Math.max(step, Math.round(price / step) * step).toPrecision(10));
};

/** The end of trading on a day, or on the next one that lies on a later bar than the entry. */
export function expiryAt(ctx: GeoCtx, t: number, entry: number): number {
  const days = daysOf(ctx);
  // Without a market (tests, an unknown symbol) a time is as good as another.
  if (!ctx.market) return Math.max(t, ctx.timeAt(ctx.index(entry) + 1));
  let c = days.closing(Math.max(t, entry));
  for (let n = 0; n < 400 && (c <= entry || ctx.index(c) <= ctx.index(entry)); n++) c = days.after(c, 1);
  return c;
}

export interface Made {
  entry: Anchor;
  /** With the premiums that count */
  legs: Leg[];
  own: OptionData;
  vol: Vol | null;
  world: World;
  pos: Position;
  out: Outcome;
  /** First expiry, Unix seconds */
  end: number;
  low: number;
  high: number;
}

const kept = new WeakMap<Drawing, { key: string; made: Made | null }>();

/** The position with its figures; null without a volatility or with a time that is over at the start. */
export function madeOf(d: Drawing, ctx: GeoCtx): Made | null {
  if (d.points.length < 2) return null;
  const s = styleOf<OptionStyle>(d);
  const [entry] = d.points;
  const own = dataOf(d);
  const vol = volAt(ctx, ctx.index(entry.t), s.volBars, own.vol);
  const size = s.size > 0 ? s.size : (ctx.market ?? marketOf(null)).contract;
  const key = `${vol?.value}|${size}`;
  const old = kept.get(d);
  if (old?.key === key) return old.made;
  const made = make(d, s, own, vol, size);
  kept.set(d, { key, made });
  return made;
}

function make(d: Drawing, s: OptionStyle, own: OptionData, vol: Vol | null, size: number): Made | null {
  const [entry] = d.points;
  if (!vol || !(entry.p > 0)) return null;
  const world: World = { spot: entry.p, vol: vol.value, rate: (own.bills?.value ?? s.rate) / 100, paid: s.paid / 100, size, now: entry.t * 1000, endOf: (x) => Number(x) * 1000 };
  const bare = own.legs.map((l, i): Leg => {
    const { t, p } = d.points[i + 1];
    const asset = l.kind === 'asset';
    return { kind: l.kind, side: l.side, count: l.count, strike: asset ? 0 : Math.max(1e-9, p), expiry: asset ? '' : String(t), premium: 0, from: l.premium === undefined ? 'estimate' : 'typed' };
  });
  const legs = bare.map((l, i): Leg => ({ ...l, premium: own.legs[i].premium ?? estimateOf(l, world) }));
  const pos = position(legs, world);
  const end = Math.min(...legs.filter((l) => l.kind !== 'asset').map((l) => Number(l.expiry)));
  if (!(end > entry.t)) return null;
  const out = outcome(legs, pos, world);
  const wide = Math.exp(s.reach * vol.value * Math.sqrt((end - entry.t) / YEAR));
  const strikes = legs.filter((l) => l.kind !== 'asset').map((l) => l.strike);
  const near = [...strikes, ...out.even].filter((p) => p > entry.p / 3 && p < entry.p * 3);
  const [a, b] = [Math.min(entry.p / wide, ...near), Math.max(entry.p * wide, ...near)];
  const edge = (b - a) * 0.04;
  return { entry, legs, own, vol, world, pos, out, end, low: Math.max(a - edge, a * 0.5), high: b + edge };
}

// --- The picture ------------------------------------------------------------------

export const COLS = 49;
export const ROWS = 64;

export interface Grid {
  /** Milliseconds of each column, the last is the expiry */
  times: Float64Array;
  /** Prices of the rows, the highest first */
  prices: Float64Array;
  /** Won or lost, row by row */
  values: Float32Array;
  /** The greatest of them, without its sign */
  most: number;
  /** Prices at which nothing is won or lost, from column to column: pieces of [column, price] */
  even: Array<Array<[number, number]>>;
}

/** `times` are those of the columns; on a logarithmic scale the rows are, too. */
export function gridOf(m: Made, times: Float64Array, log: boolean): Grid {
  const prices = Float64Array.from({ length: ROWS }, (_, i) => {
    const k = i / (ROWS - 1);
    return log ? m.high * (m.low / m.high) ** k : m.high + (m.low - m.high) * k;
  });
  const cols = times.length;
  const values = new Float32Array(cols * ROWS);
  let most = 0;
  const done: Grid['even'] = [];
  let open: Array<{ up: boolean; line: Array<[number, number]> }> = [];
  for (let c = 0; c < cols; c++) {
    const crossed: Array<{ up: boolean; price: number }> = [];
    let before = 0;
    for (let r = 0; r < ROWS; r++) {
      const v = m.pos.at(prices[r], times[c]);
      values[r * cols + c] = v;
      most = Math.max(most, Math.abs(v));
      if (r > 0 && before > 0 !== v > 0) crossed.push({ up: before > 0, price: zero(m, times[c], prices[r], prices[r - 1], before > 0) });
      before = v;
    }
    // A line goes on with the nearest crossing of its own kind.
    const next: typeof open = [];
    for (const o of open) {
      const at = o.line[o.line.length - 1][1];
      let best = -1;
      crossed.forEach((x, i) => {
        if (x.up === o.up && (best < 0 || Math.abs(x.price - at) < Math.abs(crossed[best].price - at))) best = i;
      });
      if (best < 0) {
        done.push(o.line);
        continue;
      }
      o.line.push([c, crossed[best].price]);
      crossed.splice(best, 1);
      next.push(o);
    }
    open = [...next, ...crossed.map((x) => ({ up: x.up, line: [[c, x.price]] as Array<[number, number]> }))];
  }
  return { times, prices, values, most, even: [...done, ...open.map((o) => o.line)] };
}

/** Between two prices on both sides of zero; `up`: it is won at the higher one. */
function zero(m: Made, time: number, low: number, high: number, up: boolean): number {
  let [a, b] = [low, high];
  for (let i = 0; i < 24; i++) {
    const mid = (a + b) / 2;
    if (m.pos.at(mid, time) > 0 === up) b = mid;
    else a = mid;
  }
  return (a + b) / 2;
}

// --- Changing the legs ------------------------------------------------------------

export const withLegs = (d: Drawing, points: Anchor[], legs: OwnLeg[]): Partial<Drawing> => ({ points, data: { ...d.data, legs } });

/** Its legs in place of the present ones: two steps of a plan are one standard deviation. */
export function planLegs(d: Drawing, ctx: GeoCtx, id: PlanId): Partial<Drawing> | null {
  const m = madeOf(d, ctx);
  if (!m) return null;
  const { entry, end } = m;
  const far = expiryAt(ctx, end + (end - entry.t), end);
  const raw = planned(id, 100, 'near', 'far');
  const sigma = entry.p * (m.vol?.value ?? 0.2) * Math.sqrt((end - entry.t) / YEAR);
  const step = Math.max(strikeStep(entry.p), sigma / 2);
  const strike = (l: Leg): number => strikeNear(strikeNear(entry.p) + ((l.strike - 100) / stepOf(100)) * step);
  return withLegs(
    d,
    [entry, ...raw.map((l): Anchor => (l.kind === 'asset' ? { ...entry } : { t: l.expiry === 'far' ? far : end, p: strike(l) }))],
    raw.map(({ kind, side, count }): OwnLeg => ({ kind, side, count })),
  );
}

/** The spread its legs are, wherever their strikes lie; null for one without a name */
export function planOf(d: Drawing): PlanId | null {
  const { ends, legs } = partsOf(d);
  const now = legs.map((l, i) => ({ ...l, strike: ends[i].p, expiry: ends[i].t }));
  const alike = (id: PlanId): boolean => {
    const plan = planned(id, 100, 'near', 'far').map((l) => ({ ...l, expiry: Number(l.expiry === 'far') }));
    if (plan.length !== now.length) return false;
    return plan.every((a, i) => {
      const b = now[i];
      if (a.kind !== b.kind || a.side !== b.side || a.count !== b.count) return false;
      return plan.every((c, k) => a.kind === 'asset' || c.kind === 'asset' || (Math.sign(a.strike - c.strike) === Math.sign(b.strike - now[k].strike) && Math.sign(a.expiry - c.expiry) === Math.sign(b.expiry - now[k].expiry)));
    });
  };
  return PLANS.find(alike) ?? null;
}

export function addLeg(d: Drawing, ctx: GeoCtx, kind: Kind, side: Side): Partial<Drawing> | null {
  const { legs } = dataOf(d);
  const m = madeOf(d, ctx);
  if (!m || legs.length >= MOST_LEGS) return null;
  const used = d.points.slice(1).filter((_, i) => legs[i].kind !== 'asset').map((p) => p.p);
  const sigma = m.entry.p * (m.vol?.value ?? 0.2) * Math.sqrt((m.end - m.entry.t) / YEAR);
  const step = Math.max(strikeStep(m.entry.p), sigma / 2);
  const p = strikeNear(kind === 'call' ? Math.max(m.entry.p, ...used) + step : Math.min(m.entry.p, ...used) - step);
  return withLegs(d, [...d.points, { t: m.end, p }], [...legs, { kind, side, count: 1 }]);
}

export function removeLeg(d: Drawing, i: number): Partial<Drawing> | null {
  const { legs } = dataOf(d);
  // An option has to be left: shares alone have no expiry.
  if (!legs.some((l, k) => k !== i && l.kind !== 'asset')) return null;
  return withLegs(d, d.points.filter((_, k) => k !== i + 1), legs.filter((_, k) => k !== i));
}

/** The legs with other sides, kinds or premiums; `i` counts from 0. */
export const changeLegs = (d: Drawing, change: (l: OwnLeg, i: number) => OwnLeg): Partial<Drawing> => ({ data: { ...d.data, legs: dataOf(d).legs.map(change) } });
/** Without a typed premium the model's counts again. */
export const unpriced = ({ premium: _, ...l }: OwnLeg): OwnLeg => l;

/** The entry, and the legs with the points of their strikes and expiries */
export function partsOf(d: Drawing): { entry: Anchor; ends: Anchor[]; legs: OwnLeg[] } {
  const { legs } = dataOf(d);
  return { entry: d.points[0], ends: d.points.slice(1, legs.length + 1), legs };
}
