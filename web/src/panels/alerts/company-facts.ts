import { t } from '../../core/i18n';
import { request } from '../../net/api';
import type { AlertCondition } from '../../net/types';
import { h } from '../../ui/dom';
import { figureText, unitOf } from './company';

/** What GET /api/alerts/figures tells of a stock before an alert on it is made */
export interface CompanyFigure {
  value?: number;
  /** Why there is none: 'reading', 'loss', 'blank' … */
  why?: string;
  /** Last day of its period */
  end?: string;
  source?: string;
}
export interface CompanyReport {
  date: string;
  period?: string;
  value?: number;
  forecast?: number;
  source?: string;
}
export interface CompanyReply {
  symbol: string;
  /** Whether it is a stock whose company may be known */
  covered: boolean;
  price?: number;
  figures: Record<string, CompanyFigure>;
  read: { eps?: boolean; revenue?: boolean } | null;
  eps?: CompanyReport;
  revenue?: CompanyReport;
  next?: { date: string; guessed?: boolean; forecast?: number };
  forecasts: { eps: boolean; revenue: boolean };
}
export type CompanyState = CompanyReply | { error: string } | 'loading';

/** While the server still reads what is asked for */
const AGAIN = 4_000;
/** After so many times it is asked less often: a source may rest for long. */
const QUICK_TIMES = 40;
const SLOWLY = 60_000;
const WHY = ['loss', 'few', 'unfiled', 'unsure', 'none', 'currency', 'old', 'blank'];

/** Is what the condition watches still being read? */
export function isReading(r: CompanyReply, c: AlertCondition): boolean {
  const o = c.left;
  if (!r.covered) return false;
  return o.type === 'figure' ? r.figures[o.figure ?? '']?.why === 'reading' : !r.read?.[o.figure === 'revenue' ? 'revenue' : 'eps'];
}

const isKnown = (s: CompanyState, c: AlertCondition): boolean =>
  typeof s === 'object' && 'covered' in s && s.covered && !isReading(s, c) && (c.left.type !== 'figure' || s.figures[c.left.figure ?? '']?.value !== undefined);

/** What is known now of what the condition watches, and what is not, in lines */
export function factLines(s: CompanyState, c: AlertCondition, symbol: string): string[] {
  const o = c.left;
  const name = symbol.replace(/^US:/, '');
  if (s === 'loading') return [t('alert.company.reading', { symbol: name })];
  if ('error' in s) return [t('alert.company.failed', { error: s.error })];
  if (!s.covered) return [t('alert.company.notUS')];
  if (isReading(s, c)) return [t('alert.company.reading', { symbol: name })];
  const unit = unitOf(o);
  if (o.type === 'figure') {
    const f = s.figures[o.figure ?? ''];
    if (f?.value === undefined) return [t('alert.company.missing', { symbol: name, why: t(`alert.company.why.${WHY.includes(f?.why ?? '') ? f?.why : 'blank'}`) })];
    const notes = [f.end && t('alert.company.to', { date: f.end }), f.source].filter(Boolean).join(' · ');
    return [t('alert.company.now', { symbol: name, value: figureText(f.value, unit) }) + (notes ? ` (${notes})` : '')];
  }
  const last = o.figure === 'revenue' ? s.revenue : s.eps;
  const out: string[] = [];
  if (last?.value !== undefined) {
    const notes = [last.forecast !== undefined && t('alert.company.last.forecast', { value: figureText(last.forecast, unit) }), last.source].filter(Boolean).join(' · ');
    out.push(t('alert.company.last', { date: last.date, value: figureText(last.value, unit) }) + (notes ? ` (${notes})` : ''));
  }
  const forecast = o.figure === 'eps' ? s.next?.forecast : undefined;
  if (s.next) out.push([t(s.next.guessed ? 'alert.company.next.guess' : 'alert.company.next', { date: s.next.date }), forecast !== undefined && t('alert.company.next.forecast', { value: figureText(forecast, unit) })].filter(Boolean).join(', '));
  if (c.right?.type === 'forecast' && forecast === undefined) out.push(t('alert.company.noForecast'));
  return out;
}

/** What the editor of alerts shows of a company; asked again while the server reads it. */
export class CompanyBook {
  private readonly known = new Map<string, CompanyState>();
  private readonly times = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  /** The line on the page, and what it is about */
  private shown: { el: HTMLElement; c: AlertCondition; symbol: string; many: boolean } | null = null;

  /** `draw` has the form drawn anew: a number can be filled in. */
  constructor(
    private readonly draw: () => void,
    private readonly ask: (url: string) => Promise<CompanyReply> = (url) => request<CompanyReply>(url),
  ) {}

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  get(symbol: string): CompanyState {
    const now = this.known.get(symbol);
    if (now) return now;
    this.known.set(symbol, 'loading');
    void this.load(symbol);
    return 'loading';
  }

  private async load(symbol: string): Promise<void> {
    const got = await this.ask(`/api/alerts/figures?symbol=${encodeURIComponent(symbol)}`).catch((err: Error) => ({ error: err.message }));
    if (this.closed) return;
    this.known.set(symbol, got);
    const s = this.shown;
    if (s?.symbol !== symbol) return;
    if (this.fill(s.c, symbol, s.many) !== s.c) this.draw();
    else this.write();
  }

  /** With the figure of now for a number that is still open */
  fill(c: AlertCondition, symbol: string, many: boolean): AlertCondition {
    if (many || c.left.type !== 'figure' || c.right?.type !== 'value' || c.right.value !== undefined) return c;
    const s = this.known.get(symbol);
    const v = typeof s === 'object' && 'figures' in s ? s.figures[c.left.figure ?? '']?.value : undefined;
    return v === undefined ? c : { ...c, right: { type: 'value', value: Number(v.toPrecision(3)) } };
  }

  /** The lines below a condition; they follow what arrives. */
  lines(c: AlertCondition, symbol: string, many: boolean): HTMLElement {
    const el = h('div', { class: 'alert-line muted alert-company', role: 'status', data: { hint: 'company' } });
    this.shown = { el, c, symbol, many };
    this.write();
    return el;
  }

  private write(): void {
    const s = this.shown;
    if (!s) return;
    const { type, figure } = s.c.left;
    // Of a list only its first stock is told of, as an example; one without the figure, as a fund is, says nothing.
    const state = s.symbol ? this.get(s.symbol) : null;
    const facts = state === null || (s.many && !isKnown(state, s.c)) ? [] : factLines(state, s.c, s.symbol);
    const about = [
      type === 'report' && figure === 'revenue' && t('alert.company.noRevenueForecast'),
      t(`alert.company.about.${type === 'figure' ? 'figure' : figure}`),
      s.many && t('alert.company.about.list'),
    ].filter((x) => x !== false);
    s.el.replaceChildren(...facts.map((x) => h('div', { data: { fact: '' } }, x)), h('div', null, about.join(' ')));
    clearTimeout(this.timer);
    if (state === null || typeof state !== 'object' || !('covered' in state) || !isReading(state, s.c)) return;
    const n = (this.times.get(s.symbol) ?? 0) + 1;
    this.times.set(s.symbol, n);
    this.timer = setTimeout(() => void this.load(s.symbol), n <= QUICK_TIMES ? AGAIN : SLOWLY);
  }
}
