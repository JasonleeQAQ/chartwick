import { getBars, laterMs, request } from '../../net/api';
import { svg } from '../../panels/details/svg';
import type { ChartSpan, Look } from './state';

/** The bars of a small chart, oldest first; a line has the closes alone. */
export interface Bars {
  c: readonly number[];
  o?: readonly number[];
  h?: readonly number[];
  l?: readonly number[];
}
interface Reply {
  charts: Record<string, Bars & { from: string; to: string }>;
}

/** Trading days of a span */
const DAYS: Record<ChartSpan, number> = { '1M': 21, '3M': 63, '6M': 126, '1Y': 252, '2Y': 504 };
/** More bars than this are too thin to be seen in a tile. */
const weekly = ({ span, shape }: Look): boolean => span === '2Y' || (span === '1Y' && shape === 'candles');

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
    return `${l.span} ${l.shape} ${symbol}`;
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
    const ours = this.want.filter((s) => s.startsWith('US:') && !this.others.has(s)).slice(0, BATCH);
    if (ours.length > 0 && !this.batch) void this.askMany(ours);
    this.askNext();
  }

  /** The next of those that go one by one, now or when it may be asked for */
  private askNext(): void {
    clearTimeout(this.slowly);
    if (this.one) return;
    const now = Date.now();
    slow.asked = slow.asked.filter((at) => now - at < SLOW.minute);
    const rest = this.want.filter((s) => !s.startsWith('US:') || this.others.has(s));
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
    const q = new URLSearchParams({ symbols: symbols.join(), days: String(DAYS[l.span]), tf: weekly(l) ? '1W' : '1D' });
    if (l.shape === 'candles') q.set('candles', '1');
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
    const week = weekly(l);
    const bars = await getBars(symbol, week ? '1W' : '1D', { limit: Math.round(DAYS[l.span] / (week ? 4.85 : 1)), brief: true, signal: stop.signal }).catch((err: unknown) => laterMs(err));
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

const n1 = (v: number): string => v.toFixed(1);

/** The parts of a drawing W by H: a line, or the wicks and bodies of the candles that rise and of those that fall */
export function pathsOf(b: Bars, shape: Look['shape']): { line?: string; up?: string; down?: string } {
  const candles = shape === 'candles' && b.o && b.h && b.l;
  const low = Math.min(...(candles ? b.l! : b.c));
  const high = Math.max(...(candles ? b.h! : b.c));
  const y = (v: number): number => (high > low ? H - 2 - ((v - low) / (high - low)) * (H - 4) : H / 2);
  const n = b.c.length;
  if (!candles) return { line: b.c.map((v, i) => `${i === 0 ? 'M' : 'L'}${n1((i * W) / (n - 1))} ${n1(y(v))}`).join('') };
  const step = W / n;
  const half = Math.max(0.4, step * 0.35);
  const out = { up: '', down: '' };
  b.c.forEach((c, i) => {
    const x = (i + 0.5) * step;
    const [top, end] = [y(Math.max(c, b.o![i])), y(Math.min(c, b.o![i]))];
    out[c >= b.o![i] ? 'up' : 'down'] += `M${n1(x)} ${n1(y(b.h![i]))}V${n1(y(b.l![i]))}M${n1(x - half)} ${n1(top)}h${n1(half * 2)}V${n1(Math.max(end, top + 0.6))}h${n1(-half * 2)}z`;
  });
  return out;
}

export function drawBars(b: Bars, shape: Look['shape']): SVGElement {
  const { line, up, down } = pathsOf(b, shape);
  const tone = changeOf(b) >= 0 ? 'up' : 'down';
  return svg(
    'svg',
    { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'mk-bars', 'aria-hidden': 'true' },
    ...(line ? [svg('path', { d: line, class: `line ${tone}` })] : []),
    ...(up ? [svg('path', { d: up, class: 'candle up' })] : []),
    ...(down ? [svg('path', { d: down, class: 'candle down' })] : []),
  );
}
