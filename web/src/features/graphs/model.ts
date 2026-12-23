import { figureOf, type Figure, type FigureKind, type FigurePeriod } from '../../indicators/figures';
import type { Known, MarketFacts, Statements } from '../../panels/details/api';
import { keyOf, PRICE, type GraphView, type Period, type Scale } from './state';

const DAY = 86_400_000;
/** The step of the picture's axis */
export const MONTH = 30.4375 * DAY;

export interface Point {
  /** Milliseconds */
  at: number;
  /** Null where the company told nothing */
  value: number | null;
  /** End of the period, or the day the week of a price began */
  day: string;
}
export interface Line {
  key: string;
  symbol: string;
  /** Id of the figure, or PRICE */
  figure: string;
  kind: FigureKind;
  currency: string;
  /** Lines of one unit can stand on one axis. */
  unit: string;
  /** Of the reports; the others follow the price by the week */
  reported: boolean;
  points: Point[];
}
export interface Prices {
  currency: string;
  t: number[];
  c: number[];
}
/** Why something is not drawn; `figures` are the ids it is about. */
export interface Lack {
  symbol: string;
  why: 'wait' | 'failed' | 'none' | 'few' | 'gap' | 'yearly' | 'missing' | 'ratio' | 'noPrice';
  figures?: string[];
}
/** Undefined until it is known, null when the source refused */
export interface Source {
  statements(symbol: string, period: FigurePeriod): Known<Statements> | null | undefined;
  market(symbol: string): MarketFacts | null | undefined;
  prices(symbol: string): Prices | null | undefined;
}

/** What the server calls them */
export const FILED: Record<Period, FigurePeriod> = { quarters: 'FQ', years: 'FY', months12: 'TTM' };
const time = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** What one share has of a figure at each report, for a ratio to the price; as the script "financials" takes it */
function shareOf(id: string, year: Statements, quarter: Statements): { filed: string[]; values: Array<number | null> } {
  const row = (name: string): Array<number | null> => year.rows[name] ?? [];
  const shares = row('DILUTED_SHARES_OUTSTANDING');
  const each = (list: Array<number | null>): Array<number | null> => list.map((v, i) => (v !== null && (shares[i] ?? 0) !== 0 ? v / (shares[i] as number) : null));
  if (id === 'PRICE_BOOK') return { filed: quarter.filed, values: quarter.rows.BOOK_VALUE_PER_SHARE ?? [] };
  const values = id === 'PRICE_EARNINGS' ? row('EARNINGS_PER_SHARE_DILUTED') : id === 'PRICE_SALES' ? each(row('TOTAL_REVENUE')) : id === 'PRICE_CASH_FLOW' ? each(row('FREE_CASH_FLOW')) : shares.map((v) => (v ? 1 / v : null));
  return { filed: year.filed, values };
}

/** The price against the newest report that was out on each day; nothing where that was a loss */
export function ratioPoints(prices: Prices, of: { filed: string[]; values: Array<number | null> }): Point[] {
  const out: Point[] = [];
  let i = -1;
  prices.t.forEach((sec, k) => {
    const day = dayOf(sec * 1000);
    while (i + 1 < of.filed.length && of.filed[i + 1] < day) i++;
    if (i < 0) return;
    const each = of.values[i] ?? null;
    out.push({ at: sec * 1000, day, value: each !== null && each > 0 ? prices.c[k] / each : null });
  });
  return out;
}

/** All lines of the view, and what is missing */
export function gather(v: Pick<GraphView, 'symbols' | 'figures' | 'period' | 'price'>, src: Source): { lines: Line[]; lacks: Lack[] } {
  const lines: Line[] = [];
  const lacks: Lack[] = [];
  const figures = v.figures.flatMap((e) => figureOf(e.id) ?? []);
  for (const { id: symbol } of v.symbols) {
    const said = new Set<string>();
    const lack = (why: Lack['why'], figure?: string): void => {
      const old = lacks.find((l) => l.symbol === symbol && l.why === why);
      if (old) {
        if (figure) old.figures?.push(figure);
      } else lacks.push({ symbol, why, ...(figure ? { figures: [figure] } : {}) });
      said.add(why);
    };
    const report = (period: FigurePeriod): Statements | null => {
      const got = src.statements(symbol, period);
      if (got === undefined || got === null) lack(got === null ? 'failed' : 'wait');
      else if (!got.data) lack('none');
      return got?.data ?? null;
    };
    const add = (f: Pick<Figure, 'id' | 'kind'>, currency: string, points: Point[], reported: boolean): void => {
      if (!points.some((p) => p.value !== null)) return lack('missing', f.id);
      const unit = f.id === PRICE ? `${PRICE} ${currency}` : f.kind === 'money' || f.kind === 'share' ? `${f.kind} ${currency}` : f.kind;
      lines.push({ key: keyOf(symbol, f.id), symbol, figure: f.id, kind: f.kind, currency, unit, reported, points });
    };
    for (const f of figures) {
      if (said.has('none')) break;
      if (f.group === 'price') {
        ratio(symbol, f, src, report, lack, (points) => add(f, 'USD', points, false));
        continue;
      }
      // What is owned and owed is of a day: it has no twelve months.
      let s = report(f.group === 'balance' && v.period === 'months12' ? 'FQ' : FILED[v.period]);
      if (s?.quarterly === false && v.period !== 'years') {
        lack('yearly');
        s = report('FY');
      }
      if (!s) continue;
      if (s.ends.length === 0) lack(s.why === 'gap' ? 'gap' : 'few');
      else add(f, s.currency, s.ends.map((day, i) => ({ at: time(day), day, value: s.rows[f.id]?.[i] ?? null })), true);
    }
    if (v.price) {
      const p = src.prices(symbol);
      if (p) add({ id: PRICE, kind: 'share' }, p.currency, p.t.map((t, i) => ({ at: t * 1000, day: dayOf(t * 1000), value: p.c[i] })), false);
      else lack(p === null ? 'noPrice' : 'wait');
    }
  }
  return { lines, lacks };
}

function ratio(symbol: string, f: Figure, src: Source, report: (p: FigurePeriod) => Statements | null, lack: (why: Lack['why'], figure?: string) => void, add: (points: Point[]) => void): void {
  const [year, quarter] = [report('TTM'), report('FQ')];
  const prices = src.prices(symbol);
  const market = src.market(symbol);
  if (!prices || market === undefined) lack(prices === null ? 'noPrice' : 'wait');
  if (!year || !quarter || !prices || market === undefined) return;
  // Without quarters it is a foreign company, of whose shares the one traded here may be several; with
  // several classes of shares the reports are about another one than the price.
  if (!quarter.quarterly || year.currency !== 'USD' || prices.currency !== 'USD' || market?.peFrom || market?.peWhy === 'unsure') return lack('ratio', f.id);
  if (year.ends.length === 0) return lack(year.why === 'gap' ? 'gap' : 'few');
  add(ratioPoints(prices, shareOf(f.id, year, quarter)));
}

/** From this time on; the first there is when all years are wanted */
export function beginOf(lines: readonly Line[], years: number, now: number): number {
  if (years > 0) {
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear() - years, d.getUTCMonth(), d.getUTCDate());
  }
  // The price goes back much further than the reports.
  const list = lines.some((l) => l.reported) ? lines.filter((l) => l.reported) : lines;
  return Math.min(now, ...list.flatMap((l) => l.points.find((p) => p.value !== null)?.at ?? []));
}

export interface Scaled extends Line {
  /** Where each point is drawn; null where it cannot be */
  y: Array<number | null>;
  /** The first value of the picture, which the others are measured by */
  base: number | null;
}

/** The part of a line from `begin` on, on the scale. `bad` tells that something could not be drawn there. */
export function scaled(line: Line, begin: number, scale: Scale): Scaled & { bad: boolean } {
  const points = line.points.filter((p) => p.at >= begin);
  const base = points.find((p) => p.value !== null)?.value ?? null;
  const measured = scale === 'percent' || scale === 'indexed';
  if (measured && base !== null && base <= 0) return { ...line, points, base, y: points.map(() => null), bad: true };
  let bad = false;
  const y = points.map(({ value }) => {
    if (value === null) return null;
    if (scale === 'log') {
      if (value > 0) return Math.log10(value);
      bad = true;
      return null;
    }
    if (!measured) return value;
    return (value / (base as number)) * 100 - (scale === 'percent' ? 100 : 0);
  });
  return { ...line, points, base, y, bad };
}

/** Round amounts between two powers of ten, as their logarithms */
export function logTicks(lo: number, hi: number, most: number): number[] {
  const all = (steps: readonly number[]): number[] => {
    const out: number[] = [];
    for (let e = Math.floor(lo); e <= Math.ceil(hi); e++) for (const s of steps) out.push(e + Math.log10(s));
    return out.filter((v) => v >= lo && v <= hi);
  };
  for (const steps of [[1, 1.5, 2, 3, 4, 5, 6, 8], [1, 2, 3, 5], [1, 2, 5], [1, 3], [1]]) {
    const list = all(steps);
    if (list.length <= Math.max(2, most)) return list;
  }
  const whole = all([1]);
  const step = Math.ceil(whole.length / Math.max(2, most));
  return whole.filter((_, i) => i % step === 0);
}

/** The panes of the picture: by unit, by figure, or one for all when everything is measured by its beginning */
export function panesOf<T extends Line>(lines: readonly T[], v: Pick<GraphView, 'scale' | 'apart'>): Array<{ id: string; lines: T[] }> {
  const of = (l: Line): string => (v.apart ? `${l.figure} ${v.scale === 'percent' || v.scale === 'indexed' ? '' : l.unit}` : v.scale === 'percent' || v.scale === 'indexed' ? '' : l.unit);
  const out = new Map<string, T[]>();
  for (const l of lines) out.set(of(l), [...(out.get(of(l)) ?? []), l]);
  return [...out].map(([id, list]) => ({ id, lines: list }));
}

export interface Summary {
  last: Point | null;
  /** Against a year before, and against the beginning of the picture */
  year: number | null;
  range: number | null;
  /** In percent a year, over the picture */
  pace: number | null;
}

/** In percent; of a figure that is a percentage itself, in points. From nothing or a loss there is no growth. */
const change = (kind: FigureKind, now: number | null, old: number | null): number | null => (now === null || old === null ? null : kind === 'percent' ? now - old : old > 0 ? (now / old - 1) * 100 : null);

/** What the table says of a line from `begin` on */
export function summary(line: Line, begin: number): Summary {
  const known = line.points.filter((p): p is Point & { value: number } => p.value !== null);
  const last = known.at(-1);
  if (!last) return { last: null, year: null, range: null, pace: null };
  const before = known.filter((p) => last.at - p.at >= 340 * DAY && last.at - p.at <= 380 * DAY).at(-1);
  const first = known.find((p) => p.at >= begin);
  const years = first ? (last.at - first.at) / (365.25 * DAY) : 0;
  const pace = first && years >= 1.9 && line.kind !== 'percent' && first.value > 0 && last.value > 0 ? ((last.value / first.value) ** (1 / years) - 1) * 100 : null;
  return { last, year: change(line.kind, last.value, before?.value ?? null), range: first && first !== last ? change(line.kind, last.value, first.value) : null, pace };
}
