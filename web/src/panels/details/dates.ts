import type { CorporateEvent } from '../../chart/events/source';
import { t } from '../../core/i18n';
import { h, setText } from '../../ui/dom';
import type { Corporate } from './api';
import { line, oldNote, percent, signOf, type Block, type Ctx } from './block';
import { columns, legend, monthOf } from './columns';
import { choice } from './choice';
import { plotsOf } from './plots';
import { sheet } from './sheet';
import { detailSettings } from './settings';

const DAY = 86_400_000;
export const today = (): string => new Date().toISOString().slice(0, 10);
const before = (date: string, days: number): string => new Date(Date.parse(date) - days * DAY).toISOString().slice(0, 10);

/**
 * The dividends of a year: those of the 350 days up to the last one, as the same quarter's may
 * come some days earlier than a year ago. Null when there is none, or one whose amount is not known.
 */
export function yearOfDividends(list: CorporateEvent[], now: string): number | null {
  const past = list.filter((e) => e.kind === 'dividend' && e.date <= now && e.date > before(now, 380));
  const last = past.map((e) => e.date).sort().at(-1);
  if (last === undefined) return null;
  const year = past.filter((e) => e.date > before(last, 350));
  return year.every((e) => (e.amount ?? 0) > 0) ? year.reduce((sum, e) => sum + (e.amount as number), 0) : null;
}

export interface YearYield {
  /** '' for the last twelve months */
  year: string;
  sum: number;
  price: number;
}

/**
 * What the dividends of each whole year were against its last price, and those of the last twelve months against the
 * price of now. Years without any in between count as 0; the first one is left out when the list seems to begin in it.
 */
export function yearlyYields(list: CorporateEvent[], closes: Record<string, number>, now: string): YearYield[] {
  const past = list.filter((e) => e.kind === 'dividend' && e.date <= now);
  const of = (year: number): CorporateEvent[] => past.filter((e) => e.date.startsWith(`${year}-`));
  const first = Number(past.map((e) => e.date).sort()[0]?.slice(0, 4) ?? Infinity);
  const current = Number(now.slice(0, 4));
  const out: YearYield[] = [];
  for (let y = first; y < current; y++) {
    const paid = of(y);
    const whole = y !== first || y + 1 === current || paid.length >= of(y + 1).length;
    if (whole && closes[y] > 0 && paid.every((e) => e.amount !== undefined)) out.push({ year: String(y), sum: paid.reduce((n, e) => n + (e.amount ?? 0), 0), price: closes[y] });
  }
  const sum = yearOfDividends(list, now);
  if (sum !== null && closes[current] > 0) out.push({ year: '', sum, price: closes[current] });
  return out;
}

const dollars = (v: number, currency = 'USD'): string => `${Number(v.toFixed(4))} ${currency}`;
/** Two decimals, more where the source has them, without the noise of a division. */
const perShare = (v: number): string => v.toFixed(Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 ? 2 : 4);
const askedOn = (e: Corporate): string => (e.asOf ? new Date(e.asOf * 1000).toISOString().slice(0, 10) : '');
const sourcesOf = (all: Corporate, list: CorporateEvent[]): string => Array.from(new Set(list.map((e) => e.source).filter(Boolean))).join(', ') || (all.sources ?? []).join(', ');

export const earningsBlock: Block = {
  id: 'earnings',
  draw(c) {
    const e = eventsOf(c);
    if (typeof e === 'string' || e === null) return e;
    const list = (e.events ?? []).filter((x) => x.kind === 'earnings' && (x.eps !== undefined || x.forecast !== undefined)).slice(c.large ? -24 : -9);
    if (list.length === 0) return null;
    const read = h('div', { class: 'dt-read' });
    const label = (x: CorporateEvent): string => (x.period && shortMonth(x.period)) ?? (x.expected ? `${t('det.nextOne')}, ≈ ${x.date}` : x.date);
    const text = (x: CorporateEvent): string =>
      [
        x.eps !== undefined && `${t('det.actual')} ${perShare(x.eps)}`,
        x.forecast !== undefined && `${t('det.estimate')} ${perShare(x.forecast)}`,
        x.eps !== undefined && x.surprise !== undefined && percent(x.surprise, 1),
      ]
        .filter(Boolean)
        .join(' · ');
    const pick = (n: number | null): void => {
      const x = list[n ?? list.map((v) => v.eps !== undefined).lastIndexOf(true)] ?? list[list.length - 1];
      setText(read, `${label(x)}: ${text(x)}`);
    };
    pick(null);
    const guesses = list.some((x) => x.forecast !== undefined);
    const chart = columns(
      list.map((x) => ({ label: x.period ? shortMonth(x.period) : x.expected ? t('det.nextOne') : monthOf(x.date), values: [x.forecast ?? null, x.eps ?? null] })),
      { width: Math.max(220, c.width - 24), height: c.large ? 220 : 120, classes: ['guess', 's1'], dots: true, format: (v) => String(Number(v.toFixed(2))), name: t('det.earnings'), pick },
    );
    chart.slots.forEach((el, n) => c.item(el, () => ({ label: `EPS ${label(list[n])}`, value: text(list[n]), plots: plotsOf('FQ', 'EARNINGS_PER_SHARE_DILUTED'), ...(list[n].date <= today() ? { date: list[n].date } : {}) })));
    return {
      body: [
        oldNote(list.some((x) => x.expected) ? undefined : list.at(-1)?.date),
        legend([{ cls: 's1', text: t('det.actual') }, ...(guesses ? [{ cls: 'guess', text: t('det.estimate') }] : [])]),
        chart.el,
        read,
        !guesses && h('div', { class: 'dt-note' }, t('det.noEstimates')),
        c.large &&
          sheet(c, {
            heads: [t('det.date'), t('det.period'), ...(guesses ? [t('det.estimate')] : []), t('det.actual'), ...(guesses ? [t('det.surprise')] : [])],
            rows: list.slice().reverse().map((x) => ({
              name: x.expected ? `≈ ${x.date}` : x.date,
              cells: [
                { text: x.period ? shortMonth(x.period) : '—' },
                ...(guesses ? [{ text: x.forecast === undefined ? '—' : perShare(x.forecast) }] : []),
                { text: x.eps === undefined ? '—' : perShare(x.eps) },
                ...(guesses ? [{ text: x.surprise === undefined || x.eps === undefined ? '—' : percent(x.surprise, 1), cls: signOf(x.surprise ?? 0) }] : []),
              ],
            })),
          }),
      ],
      source: sourcesOf(e, list),
      date: askedOn(e),
    };
  },
};

/** 'Sep 2026', as the sources write it, in the short form of the axis */
const shortMonth = (s: string): string => {
  const at = Date.parse(`1 ${s} UTC`);
  return Number.isNaN(at) ? s : monthOf(new Date(at).toISOString().slice(0, 10));
};

function eventsOf(c: Ctx): Corporate | 'wait' | 'failed' | null {
  if (!c.symbol.startsWith('US:')) return null;
  const e = c.get('events');
  if (e === undefined) return 'wait';
  // The figures of the company say that nobody answers.
  return e === null || e.status !== 'ok' ? null : e;
}

export const dividendsBlock: Block = {
  id: 'dividends',
  draw(c) {
    const e = eventsOf(c);
    if (e === 'wait') return null; // most have none: no word that comes and goes
    if (typeof e === 'string' || e === null) return null;
    const all = (e.events ?? []).filter((x) => x.kind === 'dividend');
    if (all.length === 0) return null;
    const now = today();
    const mode = detailSettings.get().dividends;
    const years = new Map<string, { sum: number; whole: boolean }>();
    for (const x of all) {
      const y = years.get(x.date.slice(0, 4)) ?? { sum: 0, whole: true };
      years.set(x.date.slice(0, 4), { sum: y.sum + (x.amount ?? 0), whole: y.whole && x.amount !== undefined });
    }
    const closes = mode === 'yield' ? c.get('closes') : null;
    const cash = all.at(-1)?.currency;
    interface Bar {
      label: string;
      value: number | null;
      date: string;
      faint: boolean;
      text?: string;
    }
    const bars: Bar[] =
      mode === 'yield'
        ? yearlyYields(all, closes ?? {}, now)
            .slice(c.large ? 0 : -12)
            .map(({ year, sum, price }) => {
              const value = (100 * sum) / price;
              return { label: year || t('det.yield.12'), value, date: '', faint: year === '', text: t(year ? 'det.yield.of' : 'det.yield.now', { yield: `${value.toFixed(2)}%`, sum: dollars(sum, cash), price: c.price(price) }) };
            })
        : mode === 'years'
        ? Array.from(years, ([label, y]) => ({ label, value: y.whole ? y.sum : null, date: '', faint: label === now.slice(0, 4) })).slice(c.large ? 0 : -12)
        : all.slice(c.large ? -40 : -16).map((x) => ({ label: monthOf(x.date), value: x.amount ?? null, date: x.date, faint: x.date > now }));
    const read = h('div', { class: 'dt-read' });
    const text = (b: Bar): string => b.text ?? (b.value === null ? t('det.noAmount') : dollars(b.value, cash));
    const pick = (n: number | null): void => {
      const b = bars[n ?? bars.length - 1];
      setText(read, b ? `${b.date || b.label}: ${text(b)}` : '');
    };
    pick(null);
    const known = bars.some((b) => b.value !== null);
    const chart = known && columns(
      bars.map((b) => ({ label: b.label, values: [b.value], faint: b.faint })),
      { width: Math.max(220, c.width - 24), height: c.large ? 220 : 110, classes: ['s1'], format: (v) => `${Number(v.toFixed(3))}${mode === 'yield' ? '%' : ''}`, name: t('det.dividends'), pick },
    );
    if (chart) chart.slots.forEach((el, n) => c.item(el, () => ({ label: bars[n].date || bars[n].label, value: text(bars[n]), ...(bars[n].date && bars[n].date <= now ? { date: bars[n].date } : {}) })));
    const next = all.find((x) => x.date > now);
    const sum = yearOfDividends(all, now);
    return {
      body: [
        choice('dividends', ['payments', 'years', 'yield'], mode),
        oldNote(all.at(-1)?.date),
        chart && chart.el,
        chart && read,
        mode === 'yield' && h('div', { class: 'dt-note' }, bars.length > 0 ? t('det.yield.note') : t(closes === undefined ? 'det.yield.wait' : 'det.yield.none')),
        h(
          'div',
          { class: 'dt-lines' },
          next && line(c, { label: t('det.exNext'), value: next.date, column: 'exDays' }),
          sum !== null && line(c, { label: t('det.year12'), value: dollars(sum, all.at(-1)?.currency), column: 'divShare' }),
        ),
        c.large &&
          sheet(c, {
            heads: [t('det.exDate'), t('det.payDate'), t('det.amount')],
            rows: all.slice().reverse().map((x) => ({ name: x.date, cells: [{ text: x.paid ?? '—' }, { text: x.amount === undefined ? t('det.noAmount') : dollars(x.amount, x.currency) }] })),
          }),
      ],
      source: sourcesOf(e, all),
      date: askedOn(e),
    };
  },
};
