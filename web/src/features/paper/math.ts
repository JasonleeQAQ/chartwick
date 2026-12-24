import type { AssetClass, Facts, Level, OrderRequest, OrderType, PaperAccount, PaperOrder, Position, Side, Trail } from './types';

export const signOf = (side: Side): 1 | -1 => (side === 'buy' ? 1 : -1);
export const opposite = (side: Side): Side => (side === 'buy' ? 'sell' : 'buy');
export const sideOf = (qty: number): Side => (qty >= 0 ? 'buy' : 'sell');

/** Takes the noise of floating point off. */
export const clean = (v: number, digits = 9): number => Number(v.toFixed(digits));

export function roundTo(v: number, step: number): number {
  return step > 0 ? clean(Math.round(v / step) * step) : v;
}

/** Money a move from one price to another makes on `qty` (negative: short). */
export const pnl = (f: Pick<Facts, 'point' | 'rate'>, qty: number, from: number, to: number): number => qty * (to - from) * f.point * f.rate;

export const notional = (f: Pick<Facts, 'point' | 'rate'>, qty: number, price: number): number => Math.abs(qty * price * f.point * f.rate);

export const leverageOf = (a: Pick<PaperAccount, 'settings'>, cls: AssetClass): number => Math.max(1, a.settings.leverage[cls] ?? 1);

/** Smallest quantity worth offering. */
export const QTY_STEP: Record<AssetClass, number> = { stock: 1, future: 1, index: 1, fx: 1, crypto: 0.0001 };
export const DEFAULT_QTY: Record<AssetClass, number> = { stock: 1, future: 1, index: 1, fx: 1000, crypto: 1 };

/** An order to buy below the market waits as a limit, above it as a stop; selling is the mirror image. */
export const autoType = (side: Side, price: number, last: number): 'limit' | 'stop' => ((last - price) * signOf(side) >= 0 ? 'limit' : 'stop');

/** That much of a position in whole steps; 0 when it would be nothing or all of it. */
export function partOf(size: number, percent: number, cls: AssetClass | undefined): number {
  const step = cls === 'crypto' ? 1e-6 : 1;
  const qty = clean(Math.floor((size * percent) / 100 / step + 1e-9) * step);
  return qty < size ? qty : 0;
}

// --- Distances of a take-profit or stop-loss ----------------------------------------

export type ExitUnit = 'price' | 'ticks' | 'percent' | 'money';
export const EXIT_UNITS: readonly ExitUnit[] = ['price', 'ticks', 'percent', 'money'];

export interface ExitBase {
  side: Side;
  entry: number;
  /** Units it is for */
  qty: number;
  facts: Facts;
}

const way = (kind: 'tp' | 'sl', side: Side): number => (kind === 'tp' ? signOf(side) : -signOf(side));

/** The price of an exit given as a distance from the entry. */
export function exitPrice(kind: 'tp' | 'sl', unit: ExitUnit, value: number, b: ExitBase): number {
  if (unit === 'price') return value;
  const { tick, point, rate } = b.facts;
  const per = b.qty * point * rate;
  const d = unit === 'ticks' ? value * tick : unit === 'percent' ? (b.entry * value) / 100 : per > 0 ? value / per : 0;
  return roundTo(b.entry + way(kind, b.side) * d, tick);
}

/** The same exit as a value of `unit`. */
export function exitValue(kind: 'tp' | 'sl', unit: ExitUnit, price: number, b: ExitBase): number {
  if (unit === 'price') return price;
  const d = (price - b.entry) * way(kind, b.side);
  const { tick, point, rate } = b.facts;
  if (unit === 'ticks') return Math.round(d / tick);
  if (unit === 'percent') return b.entry > 0 ? clean((d / b.entry) * 100, 2) : 0;
  return clean(d * b.qty * point * rate, 2);
}

// --- How much -----------------------------------------------------------------------

export type QtyUnit = 'units' | 'value' | 'equity' | 'riskPct' | 'riskMoney';
export const QTY_UNITS: readonly QtyUnit[] = ['units', 'value', 'equity', 'riskPct', 'riskMoney'];

/** Units for an amount given in another way; 0 when it cannot be told (risk without a stop-loss). */
export function unitsFor(unit: QtyUnit, value: number, b: { entry: number; stop?: number; equity: number; facts: Facts }): number {
  const { point, rate } = b.facts;
  const step = QTY_STEP[b.facts.class] ?? 1;
  const down = (q: number): number => (Number.isFinite(q) && q > 0 ? clean(Math.floor(q / step + 1e-9) * step) : 0);
  if (unit === 'units') return value;
  const each = b.entry * point * rate;
  if (unit === 'value') return down(value / each);
  if (unit === 'equity') return down((b.equity * value) / 100 / each);
  const loss = b.stop ? Math.abs(b.entry - b.stop) * point * rate : 0;
  const risk = unit === 'riskMoney' ? value : (b.equity * value) / 100;
  return loss > 0 ? down(risk / loss) : 0;
}

/** How far behind the price a trailing stop runs. */
export const trailDistance = (l: Trail, price: number, tick: number): number => (l.unit === 'percent' ? (price * l.value) / 100 : l.unit === 'ticks' ? l.value * tick : l.value);

export interface Preview {
  notional: number;
  margin: number;
  available: number;
  fee: number;
  tickValue: number;
  risk: number | null;
  reward: number | null;
  ratio: number | null;
}

export function feeOf(a: Pick<PaperAccount, 'settings'>, qty: number, value: number): number {
  const { type, value: v } = a.settings.commission;
  return type === 'percent' ? (value * v) / 100 : type === 'unit' ? Math.abs(qty) * v : v;
}

/** What an order would cost and could win; `entry` is the price it is expected at. */
export function preview(a: PaperAccount, f: Facts, o: { symbol: string; side: Side; qty: number; entry: number; levels?: Level[] }): Preview {
  const value = notional(f, o.qty, o.entry);
  const held = a.positions[o.symbol]?.qty ?? 0;
  // What only closes something needs no margin.
  const opens = Math.max(0, o.qty - (held * signOf(o.side) < 0 ? 2 * Math.abs(held) : 0));
  let risk: number | null = null;
  let reward: number | null = null;
  for (const l of o.levels ?? []) {
    const q = (o.qty * l.percent) / 100;
    const sl = l.trail ? o.entry - signOf(o.side) * trailDistance(l.trail, o.entry, f.tick) : l.sl;
    if (sl) risk = (risk ?? 0) - pnl(f, q * signOf(o.side), o.entry, sl);
    if (l.tp) reward = (reward ?? 0) + pnl(f, q * signOf(o.side), o.entry, l.tp);
  }
  return {
    notional: value,
    margin: notional(f, opens, o.entry) / leverageOf(a, f.class),
    available: a.figures.available,
    fee: feeOf(a, o.qty, value),
    tickValue: o.qty * f.tick * f.point * f.rate,
    risk,
    reward,
    ratio: risk && reward && risk > 0 ? reward / risk : null,
  };
}

// --- Orders -------------------------------------------------------------------------

/** The price an order waits for; a stop-limit's stop until it is reached. */
export function orderPrice(o: Pick<PaperOrder, 'type' | 'limit' | 'stop' | 'triggered'>): number | undefined {
  if (o.type === 'limit' || (o.type === 'stop_limit' && o.triggered)) return o.limit;
  return o.type === 'market' ? undefined : o.stop;
}

/** Moves an entry with its take-profits and stop-losses. */
export function shiftOrder(o: PaperOrder, by: number, tick: number): { limit?: number; stop?: number; levels?: Level[] } {
  const go = (p: number | undefined): number | undefined => (p ? roundTo(p + by, tick) : undefined);
  const out: { limit?: number; stop?: number; levels?: Level[] } = {};
  if (o.limit) out.limit = go(o.limit);
  if (o.stop && o.type !== 'trailing') out.stop = go(o.stop);
  if (o.levels?.length) out.levels = o.levels.map((l) => ({ ...l, ...(l.tp ? { tp: go(l.tp) } : {}), ...(l.sl ? { sl: go(l.sl) } : {}) }));
  return out;
}

/** The exits a position has, as levels to be edited. */
export function levelsOf(a: PaperAccount, p: Position): Level[] {
  const size = Math.abs(p.qty);
  const groups = new Map<string, Level>();
  for (const o of a.orders) {
    if (o.symbol !== p.symbol || !o.role) continue;
    const key = o.group || o.id;
    const l = groups.get(key) ?? { percent: clean(Math.min(100, (o.qty / size) * 100), 2) };
    if (o.role === 'tp') l.tp = o.limit;
    else if (o.type === 'trailing' && o.trail) l.trail = o.trail;
    else l.sl = o.stop;
    groups.set(key, l);
  }
  return [...groups.values()];
}

/** Puts a take-profit or stop-loss at `price` into levels: on the first that lacks it, or in place of the only one. */
export function withExit(levels: readonly Level[], kind: 'tp' | 'sl', price: number): Level[] {
  if (levels.length === 0) return [{ percent: 100, [kind]: price }];
  const i = Math.max(0, levels.findIndex((l) => !l[kind] && !(kind === 'sl' && l.trail)));
  return levels.map((l, k) => {
    if (k !== i) return l;
    const next = { ...l, [kind]: price };
    if (kind === 'sl') delete next.trail;
    return next;
  });
}

/** Is a price a take-profit or a stop-loss for an entry on `side`? */
export const exitKind = (side: Side, ref: number, price: number): 'tp' | 'sl' => ((price - ref) * signOf(side) > 0 ? 'tp' : 'sl');

/** Leaves out what a type does not use. */
export function tidyRequest(r: OrderRequest): OrderRequest {
  const has = (t: OrderType[]): boolean => t.includes(r.type);
  const out: OrderRequest = { clientId: r.clientId, symbol: r.symbol, side: r.side, type: r.type, qty: r.qty, tif: r.tif ?? 'gtc' };
  if (has(['limit', 'stop_limit'])) out.limit = r.limit;
  if (has(['stop', 'stop_limit'])) out.stop = r.stop;
  if (r.type === 'trailing') out.trail = r.trail;
  if (r.tif === 'gtd') out.expiresAt = r.expiresAt;
  const levels = (r.levels ?? []).filter((l) => l.tp || l.sl || l.trail);
  if (levels.length > 0) out.levels = levels;
  return out;
}

// --- Two entries of which one cancels the other -------------------------------------

/** The other working entry of a pair. */
export const partnerOf = (a: Pick<PaperAccount, 'orders'>, o: PaperOrder): PaperOrder | undefined =>
  o.role || !o.group || o.status !== 'working' ? undefined : a.orders.find((x) => x.id !== o.id && !x.role && x.group === o.group);

/** The entries `o` could become a pair with. */
export const pairable = (a: Pick<PaperAccount, 'orders'>, o: PaperOrder): PaperOrder[] =>
  o.role || o.type === 'market' ? [] : a.orders.filter((x) => x.id !== o.id && x.symbol === o.symbol && !x.role && x.type !== 'market' && x.id !== partnerOf(a, o)?.id);

export type PairKind = 'breakout' | 'range';

/**
 * Two orders as far above the last price as below it, one of them at `price`: to go with the price when it leaves
 * (stops), or against it at the edges (limits). Null at the price itself, or where one would lie below zero.
 */
export function pairAround(kind: PairKind, price: number, last: number, tick: number): { buy: number; sell: number; type: 'stop' | 'limit' } | null {
  const other = roundTo(2 * last - price, tick);
  const at = roundTo(price, tick);
  const [high, low] = [Math.max(at, other), Math.min(at, other)];
  if (!(low > 0) || high <= last || low >= last) return null;
  return kind === 'breakout' ? { buy: high, sell: low, type: 'stop' } : { buy: low, sell: high, type: 'limit' };
}

/** The exits of one entry as far from another, on its side of it. */
export function sameExits(levels: readonly Level[], from: { side: Side; price: number }, to: { side: Side; price: number }, tick: number): Level[] {
  const turn = signOf(from.side) * signOf(to.side);
  const go = (p: number): number => roundTo(to.price + (p - from.price) * turn, tick);
  return levels.map((l) => ({ ...l, ...(l.tp ? { tp: go(l.tp) } : {}), ...(l.sl ? { sl: go(l.sl) } : {}) }));
}

/** End of this week (Saturday 0:00) or month in the browser's zone, as a date an order is good till. */
export function endOf(span: 'week' | 'month', now: number): number {
  const d = new Date(now * 1000);
  const days = (6 - d.getDay() + 7) % 7 || 7;
  const end = span === 'week' ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + days) : new Date(d.getFullYear(), d.getMonth() + 1, 1);
  return end.getTime() / 1000;
}

/** How long bars last at most: the next one must not begin before the engine thinks this one is over (short days, summer time). */
export function sizeOf(bars: ReadonlyArray<{ t: number }>, size: number, end: number): number {
  let n = Math.min(size, end - (bars.at(-1)?.t ?? 0));
  for (let i = 1; i < bars.length; i++) n = Math.min(n, bars[i].t - bars[i - 1].t);
  return Math.max(1, n);
}
