import { Emitter } from '../../core/events';
import { prefs } from '../../core/store';
import { isAbort } from '../../net/api';
import { getReport } from './api';
import { portfolios } from './store';
import { SPANS, type Portfolio, type Report, type SpanId } from './types';

export const TABS = ['holdings', 'performance', 'breakdown', 'upcoming', 'transactions'] as const;
export type Tab = (typeof TABS)[number];
export const PLOTS = ['growth', 'value', 'fall'] as const;
export type PlotKind = (typeof PLOTS)[number];
/** What stands in the columns of the holdings: the position, or one of the tables of figures the watchlist has */
export const COLS = ['position', 'price', 'financials', 'performance', 'risk', 'technical', 'earnings', 'dividends'] as const;
export type ColsId = (typeof COLS)[number];
export const GROUPS = ['holding', 'kind', 'industry', 'currency', 'exchange'] as const;
export type Group = (typeof GROUPS)[number];
/** The parts of the whole as a ring or as bars, or what each has gained */
export const SHAPES = ['ring', 'bars', 'gains'] as const;
export type Shape = (typeof SHAPES)[number];

export interface Look {
  /** The portfolio that is open */
  id: string;
  tab: Tab;
  span: SpanId;
  plot: PlotKind;
  group: Group;
  shape: Shape;
  cols: ColsId;
  /** What the rows of the holdings stand under; 'holding' is each by itself */
  by: Group;
  /** Holdings that are closed are listed too */
  closed: boolean;
}

const LOOK = 'portfolio.view';
const NEW: Look = { id: '', tab: 'holdings', span: 'All', plot: 'growth', group: 'holding', shape: 'ring', cols: 'position', by: 'holding', closed: false };
const one = <T>(all: readonly T[], v: unknown, or: T): T => all.find((x) => x === v) ?? or;

export function getLook(): Look {
  const v = prefs.get<Partial<Look>>(LOOK, {}) ?? {};
  return {
    id: typeof v.id === 'string' ? v.id : '',
    tab: one(TABS, v.tab, NEW.tab),
    span: one(SPANS, v.span, NEW.span),
    plot: one(PLOTS, v.plot, NEW.plot),
    group: one(GROUPS, v.group, NEW.group),
    shape: one(SHAPES, v.shape, NEW.shape),
    cols: one(COLS, v.cols, NEW.cols),
    by: one(GROUPS, v.by, NEW.by),
    closed: v.closed === true,
  };
}
export const setLook = (patch: Partial<Look>): void => prefs.set(LOOK, { ...getLook(), ...patch });

const SOON_MS = 2500;
const LATER_MS = 60_000;
const FAILED_MS = 15_000;

/** The portfolio that is open, with what the server has worked out of it. */
export class Desk {
  readonly events = new Emitter<{ changed: void }>();
  report: Report | null = null;
  error = '';
  busy = false;
  private abort: AbortController | null = null;
  private timer = 0;
  private asked = '';
  private readonly off: Array<() => void>;

  constructor() {
    this.off = [portfolios.events.on('changed', () => this.changed()), prefs.on(LOOK, () => this.changed())];
    const seen = (): void => {
      if (!document.hidden) this.ask();
    };
    document.addEventListener('visibilitychange', seen);
    this.off.push(() => document.removeEventListener('visibilitychange', seen));
  }

  get id(): string {
    const { id } = getLook();
    return portfolios.get(id) ? id : (portfolios.list()[0]?.id ?? '');
  }
  get data(): Portfolio | undefined {
    return portfolios.get(this.id);
  }
  /** Whether the report is about all that was entered */
  get fresh(): boolean {
    return this.report !== null && this.report.id === this.id && this.report.rev === portfolios.revOf(this.id);
  }

  private changed(): void {
    if (this.report && this.report.id !== this.id) this.report = null;
    // Until the server has every change it could only tell of what was before.
    const rev = portfolios.revOf(this.id);
    if (this.id && rev > 0 && `${this.id} ${rev}` !== this.asked) this.ask();
    this.events.emit('changed', undefined);
  }

  ask(): void {
    window.clearTimeout(this.timer);
    this.abort?.abort();
    const { id } = this;
    const rev = portfolios.revOf(id);
    this.asked = `${id} ${rev}`;
    if (!id || rev === 0) return void (this.busy = false);
    const abort = (this.abort = new AbortController());
    this.busy = true;
    const again = (ms: number): void => void (this.timer = window.setTimeout(() => (document.hidden ? undefined : this.ask()), ms));
    getReport(id, abort.signal).then(
      (r) => {
        if (abort.signal.aborted) return;
        [this.busy, this.error, this.report] = [false, '', r];
        again(r.pending.length > 0 ? SOON_MS : LATER_MS);
        this.events.emit('changed', undefined);
      },
      (err: unknown) => {
        if (abort.signal.aborted || isAbort(err)) return;
        [this.busy, this.error] = [false, (err as Error).message];
        again(FAILED_MS);
        this.events.emit('changed', undefined);
      },
    );
  }

  destroy(): void {
    window.clearTimeout(this.timer);
    this.abort?.abort();
    this.off.forEach((f) => f());
    this.events.clear();
  }
}
