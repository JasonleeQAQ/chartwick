import { getBars, laterMs, request } from '../../net/api';
import type { BarsResponse } from '../../net/types';
import { svg } from '../../panels/details/svg';
import { paramOf } from './params';
import type { ChartSpan, Look } from './state';

/** The bars of a small chart, oldest first; a line has the closes alone. */
export interface Bars {
  c: readonly number[];
  o?: readonly number[];
  h?: readonly number[];
  l?: readonly number[];
  v?: readonly number[];
  /** Averages by their names; each ends with the last bar and may begin later than the first */
  lines?: Readonly<Record<string, readonly number[]>>;
}
interface Reply {
  charts: Record<string, Bars & { from: string; to: string }>;
}

/** Trading days of a span */
const DAYS: Record<ChartSpan, number> = { '1M': 21, '3M': 63, '6M': 126, YTD: 252, '1Y': 252, '2Y': 504 };
/** More bars than this are too thin to be seen in a tile. */
const weekly = ({ span, shape }: Look): boolean => span === '2Y' || ((span === '1Y' || span === 'YTD') && hasEnds(shape));
/** Shapes that need more than the closes */
const hasEnds = (shape: Look['shape']): boolean => shape === 'candles' || shape === 'bars';
const averagesOf = (l: Look): string[] => l.with.filter((x) => x !== 'volume');
/** As many as the server works out for one question */
const MOST_LINES = 4;

const KEPT = 5 * 60_000;
/** Charts in memory at most, and symbols in one question */
const MOST = 1200;
const BATCH = 60;
const WAIT = 120;
/**
 * What the server has no days of comes from the source of the charts, one after another: only what stays in sight
 * for a second, with a pause between two, and not more in a minute than somebody can look at. After some without an
 * answer the source is left alone, or it would refuse the charts as well.
 */
export const SLOW = { sight: 1000, pause: 300, minute: 60_000, most: 40, fails: 3, rest: 5 * 60_000 } as const;
/** When they were asked for; the page may be opened anew in the meantime. */
const slow = { asked: [] as number[], fails: 0, until: 0 };
export const forgetSlow = (): void => void Object.assign(slow, { asked: [], fails: 0, until: 0 });

const W = 240;
const H = 84;

/** Loads the charts of the tiles that are in the page, and those only. */
export class SmallCharts {
  private readonly kept = new Map<string, { at: number; bars: Bars | null }>();
  private want: string[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private batch: AbortController | null = null;
  private batched: string[] = [];
  private one: { symbol: string; stop: AbortController } | null = null;
  private slowly: ReturnType<typeof setTimeout> | undefined;
  /** Since when a symbol is in sight */
  private readonly since = new Map<string, number>();
  /** Symbols the server said it has no days of */
  private readonly others = new Set<string>();

  constructor(
    private readonly look: () => Look,
    private readonly came: (symbol: string, bars: Bars | null) => void,
  ) {}

  private key(symbol: string): string {
    const l = this.look();
    return `${l.span} ${l.shape} ${l.with.join()} ${symbol}`;
  }

  /** undefined while it is not known */
  get(symbol: string): Bars | null | undefined {
    return this.kept.get(this.key(symbol))?.bars;
  }

  /** The tiles there are now: those without a chart, or with an old one, are asked for after a moment of rest. */
  show(symbols: readonly string[]): void {
    const now = Date.now();
    this.want = symbols.filter((s) => now - (this.kept.get(this.key(s))?.at ?? 0) > KEPT);
    const seen = new Set(symbols);
    for (const s of this.since.keys()) if (!seen.has(s)) this.since.delete(s);
    for (const s of symbols) if (!this.since.has(s)) this.since.set(s, now);
    if (this.one && !seen.has(this.one.symbol)) this.stopOne();
    if (this.want.length === 0) clearTimeout(this.slowly);
    if (this.batch && !this.batched.some((s) => symbols.includes(s))) this.stopBatch();
    clearTimeout(this.timer);
    if (this.want.length > 0) this.timer = setTimeout(() => this.ask(), WAIT);
  }

  /** Another span or shape: what is on its way is of no use. */
  reset(): void {
    clearTimeout(this.timer);
    this.stopBatch();
    this.others.clear();
    clearTimeout(this.slowly);
    this.stopOne();
  }

  private stopBatch(): void {
    this.batch?.abort();
    this.batch = null;
    this.batched = [];
  }

  private stopOne(): void {
    this.one?.stop.abort();
    this.one = null;
  }

  private keep(key: string, symbol: string, bars: Bars | null): void {
    this.kept.delete(key);
    this.kept.set(key, { at: Date.now(), bars });
    for (const old of this.kept.keys()) {
      if (this.kept.size <= MOST) break;
      this.kept.delete(old);
    }
    this.want = this.want.filter((s) => s !== symbol);
    this.came(symbol, bars);
  }

  private ask(): void {
    const ours = this.want.filter((s) => isKept(s) && !this.others.has(s)).slice(0, BATCH);
    if (ours.length > 0 && !this.batch) void this.askMany(ours);
    this.askNext();
  }

  /** The next of those that go one by one, now or when it may be asked for */
  private askNext(): void {
    clearTimeout(this.slowly);
    if (this.one) return;
    const now = Date.now();
    slow.asked = slow.asked.filter((at) => now - at < SLOW.minute);
    const rest = this.want.filter((s) => !isKept(s) || this.others.has(s));
    if (rest.length === 0) return;
    const sinceOf = (s: string): number => this.since.get(s) ?? now;
    const next = rest.reduce((a, b) => (sinceOf(b) < sinceOf(a) ? b : a));
    const last = slow.asked[slow.asked.length - 1] ?? 0;
    const at = Math.max(sinceOf(next) + SLOW.sight, last + SLOW.pause, slow.until, slow.asked.length >= SLOW.most ? slow.asked[0] + SLOW.minute : 0);
    if (at > now) this.slowly = setTimeout(() => this.askNext(), at - now);
    else void this.askOne(next);
  }

  private async askMany(symbols: string[]): Promise<void> {
    const stop = new AbortController();
    this.batch = stop;
    this.batched = symbols;
    const l = this.look();
    const q = new URLSearchParams({ symbols: symbols.join(), days: l.span === 'YTD' ? 'ytd' : String(DAYS[l.span]), tf: weekly(l) ? '1W' : '1D' });
    if (hasEnds(l.shape)) q.set('candles', '1');
    if (l.with.includes('volume')) q.set('volume', '1');
    const lines = averagesOf(l);
    if (lines.length > 0) q.set('lines', lines.slice(0, MOST_LINES).join());
    const keys = symbols.map((s) => this.key(s));
    const r = await request<Reply>(`/api/markets/charts?${q.toString()}`, { signal: stop.signal }).catch(() => null);
    if (stop.signal.aborted) return;
    this.stopBatch();
    // No answer: the next refresh asks again.
    if (!r) return;
    symbols.forEach((s, i) => {
      const bars = r.charts[s];
      if (bars) this.keep(keys[i], s, bars);
      else this.others.add(s);
    });
    this.ask();
  }

  private async askOne(symbol: string): Promise<void> {
    const stop = new AbortController();
    this.one = { symbol, stop };
    slow.asked.push(Date.now());
    const l = this.look();
    const key = this.key(symbol);
    const longest = Math.max(0, ...averagesOf(l).map((x) => paramOf(x)?.days ?? 0));
    const got = await getBars(symbol, '1D', { limit: DAYS[l.span] + longest, brief: true, signal: stop.signal }).catch((err: unknown) => laterMs(err));
    const bars = typeof got === 'number' || !got ? got : cutTo(got, l);
    if (stop.signal.aborted) return;
    this.one = null;
    if (typeof bars === 'number') {
      // Other pages have had their turns: this one keeps its place.
      slow.asked.pop();
      slow.until = Math.max(slow.until, Date.now() + bars);
      return this.askNext();
    }
    slow.fails = bars ? 0 : slow.fails + 1;
    if (slow.fails >= SLOW.fails) Object.assign(slow, { fails: 0, until: Date.now() + SLOW.rest });
    this.keep(key, symbol, bars && bars.c.length > 1 ? bars : null);
    this.askNext();
  }
}

/** What the price did from the first bar to the last, in percent */
export const changeOf = (b: Bars): number => (b.c[b.c.length - 1] / b.c[0] - 1) * 100;

/** The stocks whose days the server may keep: they are asked for together. */
const isKept = (symbol: string): boolean => /^(US|HKEX|SSE|SZSE|TSE):/.test(symbol);

/** An average at each place of `c`, NaN where there are too few before it */
export function average(c: readonly number[], days: number, kind: 'sma' | 'ema'): number[] {
  const out: number[] = [];
  let sum = 0;
  let last = NaN;
  c.forEach((v, i) => {
    sum += v - (i >= days ? c[i - days] : 0);
    if (i < days - 1) out.push(NaN);
    else {
      last = kind === 'sma' || i === days - 1 ? sum / days : last + (2 / (days + 1)) * (v - last);
      out.push(last);
    }
  });
  return out;
}

const DAY = 86_400_000;
const mondayOf = (t: number): number => Math.floor((t / DAY + 3) / 7);

/** Days from the source of the charts as the server would have sent them: the span alone, as weeks where the days are too thin, with the averages over days */
export function cutTo(b: Partial<BarsResponse> & Pick<BarsResponse, 'c'>, l: Look): Bars {
  const { c } = b;
  const t = b.t ?? [];
  const year = new Date(t[t.length - 1] ?? 0).getUTCFullYear();
  const first = l.span === 'YTD' && t.length > 0 ? Math.max(0, t.findIndex((x) => new Date(x).getUTCFullYear() === year) - 1) : Math.max(0, c.length - DAYS[l.span]);
  // The bars by the places of their first and last day
  const spans: Array<[number, number]> = [];
  for (let i = first; i < c.length; i++) {
    const last = spans[spans.length - 1];
    if (weekly(l) && t.length > 0 && last && mondayOf(t[i]) === mondayOf(t[last[0]])) last[1] = i;
    else spans.push([i, i]);
  }
  const over = (list: readonly number[] | undefined, of: (part: readonly number[]) => number): number[] | undefined => (list ? spans.map(([x, y]) => of(list.slice(x, y + 1))) : undefined);
  const lines = Object.fromEntries(
    averagesOf(l).map((id) => {
      const p = paramOf(id);
      const all = p && p.family !== 'rsi' ? average(c, p.days, p.family) : [];
      return [id, spans.map(([, y]) => all[y]).filter(Number.isFinite)];
    }),
  );
  return {
    c: spans.map(([, y]) => c[y]),
    ...(hasEnds(l.shape) ? { o: over(b.o, (x) => x[0]), h: over(b.h, (x) => Math.max(...x)), l: over(b.l, (x) => Math.min(...x)) } : {}),
    ...(l.with.includes('volume') ? { v: over(b.v, (x) => x.reduce((p, q) => p + q, 0)) } : {}),
    lines,
  };
}

const n1 = (v: number): string => v.toFixed(1);
/** The share of the height that is the volume's */
const VOLUME = 0.22;

/** The parts of a drawing W by H */
export interface Paths {
  line?: string;
  area?: string;
  /** The wicks and bodies of the bars that rise and of those that fall */
  up?: string;
  down?: string;
  volume?: string;
  lines: Array<{ id: string; d: string }>;
}
export function pathsOf(b: Bars, shape: Look['shape']): Paths {
  const ends = hasEnds(shape) && b.o && b.h && b.l;
  const averages = Object.entries(b.lines ?? {}).filter(([, v]) => v.length > 1);
  // An average far from the price would press the price flat: it goes out of the picture instead.
  let low = Math.min(...(ends ? b.l! : b.c));
  let high = Math.max(...(ends ? b.h! : b.c));
  const room = (high - low) * 0.6;
  const near = averages.flatMap(([, v]) => v).filter((v) => v > low - room && v < high + room);
  low = Math.min(low, ...near);
  high = Math.max(high, ...near);
  const y = (v: number): number => (high > low ? H - 2 - ((v - low) / (high - low)) * (H - 4) : H / 2);
  const n = b.c.length;
  const step = W / n;
  const x = (i: number): number => (ends ? (i + 0.5) * step : (i * W) / (n - 1));
  const path = (v: readonly number[], from: number): string => v.map((p, i) => `${i === 0 ? 'M' : 'L'}${n1(x(from + i))} ${n1(y(p))}`).join('');
  const out: Paths = { lines: averages.map(([id, v]) => ({ id, d: path(v, n - v.length) })) };
  const most = Math.max(0, ...(b.v ?? []));
  const half = Math.max(0.4, step * 0.35);
  if (b.v && most > 0) out.volume = b.v.map((v, i) => `M${n1(Math.max(0, x(i) - half))} ${H}v${n1((-v / most) * H * VOLUME)}h${n1(half * 2)}V${H}z`).join('');
  if (!ends) {
    out.line = path(b.c, 0);
    if (shape === 'area') out.area = `${out.line}L${W} ${H}L0 ${H}z`;
    return out;
  }
  out.up = '';
  out.down = '';
  b.c.forEach((c, i) => {
    const open = b.o![i];
    const [top, end] = [y(Math.max(c, open)), y(Math.min(c, open))];
    const wick = `M${n1(x(i))} ${n1(y(b.h![i]))}V${n1(y(b.l![i]))}`;
    const body = shape === 'bars' ? `M${n1(x(i) - half)} ${n1(y(open))}H${n1(x(i))}M${n1(x(i))} ${n1(y(c))}h${n1(half)}` : `M${n1(x(i) - half)} ${n1(top)}h${n1(half * 2)}V${n1(Math.max(end, top + 0.6))}h${n1(-half * 2)}z`;
    out[c >= open ? 'up' : 'down'] += wick + body;
  });
  return out;
}

export function drawBars(b: Bars, shape: Look['shape']): SVGElement {
  const { line, area, up, down, volume, lines } = pathsOf(b, shape);
  const tone = changeOf(b) >= 0 ? 'up' : 'down';
  const kind = shape === 'bars' ? 'bar' : 'candle';
  return svg(
    'svg',
    { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'mk-bars', 'aria-hidden': 'true' },
    ...(volume ? [svg('path', { d: volume, class: 'volume' })] : []),
    ...(area ? [svg('path', { d: area, class: `area ${tone}` })] : []),
    ...(up ? [svg('path', { d: up, class: `${kind} up` })] : []),
    ...(down ? [svg('path', { d: down, class: `${kind} down` })] : []),
    ...lines.map((x) => svg('path', { d: x.d, class: 'average', 'data-line': x.id })),
    ...(line ? [svg('path', { d: line, class: `line ${tone}` })] : []),
  );
}
