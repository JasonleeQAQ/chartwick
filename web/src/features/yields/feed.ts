import { isAbort, request } from '../../net/api';
import { Again } from '../calendar/parts';
import type { MarketCode } from './countries';
import { monthsBefore, type CurvesReply, type SpreadReply } from './model';

const today = (): string => new Date().toISOString().slice(0, 10);
const rest = (r: { state: string; next?: number }): number => (r.state === 'unavailable' ? Math.max(15_000, (r.next ?? 0) * 1000 - Date.now() + 1_000) : 1_800_000);

/** The first time the server reads one year after the other, one for each time it is asked: asked more slowly it takes longer. */
const SOON_MS = 700;

/** What the page has of one country, and the asking for it */
export class Feed {
  curves: CurvesReply | null = null;
  spread: SpreadReply | null = null;
  failed: { curve?: string; spread?: string } = {};
  private own = '';
  private pair: readonly [string, string] = ['10Y', '2Y'];
  private readonly asking: { curve?: AbortController; spread?: AbortController } = {};
  private readonly again = { curve: new Again(() => this.loadCurves()), spread: new Again(() => this.loadSpread()) };

  constructor(
    readonly code: MarketCode,
    private readonly drawn: { curve(): void; spread(): void },
  ) {}

  /** The days that are asked for: a month and a year before the newest, and one that was chosen */
  days(): { month: string; year: string; own: string } {
    const base = this.curves?.latest ?? today();
    return { month: monthsBefore(base, 1), year: monthsBefore(base, 12), own: this.own };
  }

  setDay(own: string): void {
    this.own = own;
    this.loadCurves();
  }

  setPair(pair: readonly [string, string]): void {
    this.pair = pair;
    this.spread = null;
    this.loadSpread();
  }

  loadCurves(): void {
    const { month, year, own } = this.days();
    const base = this.curves?.latest ?? today();
    this.ask<CurvesReply>('curve', `/api/yields?${this.code === 'US' ? '' : `country=${this.code}&`}${[month, year, own].filter(Boolean).map((d) => `date=${d}`).join('&')}`, (r) => {
      const known = this.curves?.latest;
      this.curves = r;
      // "A month ago" counts from the last day there is, which the first answer tells.
      if (r.latest && r.latest !== known && r.latest !== base) return this.loadCurves();
      this.drawn.curve();
      this.again.curve.in(r.more && r.curves.length === 0 ? 3_000 : rest(r));
    });
  }

  loadSpread(): void {
    const [a, b] = this.pair;
    this.ask<SpreadReply>('spread', `/api/yields/spread?${this.code === 'US' ? '' : `country=${this.code}&`}a=${a}&b=${b}`, (r) => {
      this.spread = r;
      this.drawn.spread();
      this.again.spread.in(r.missing && r.state === 'ok' ? SOON_MS : rest(r));
    });
  }

  private ask<T>(which: 'curve' | 'spread', path: string, got: (r: T) => void): void {
    this.asking[which]?.abort();
    const one = (this.asking[which] = new AbortController());
    request<T>(path, { signal: one.signal }).then(
      (r) => {
        if (one.signal.aborted) return;
        delete this.failed[which];
        got(r);
      },
      (err: Error) => {
        if (one.signal.aborted || isAbort(err)) return;
        this.failed[which] = err.message;
        this.drawn[which]();
        this.again[which].in(60_000);
      },
    );
  }

  destroy(): void {
    this.asking.curve?.abort();
    this.asking.spread?.abort();
    this.again.curve.destroy();
    this.again.spread.destroy();
  }
}
