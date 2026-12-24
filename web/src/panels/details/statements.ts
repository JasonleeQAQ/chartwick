import { formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import type { FigurePeriod } from '../../indicators/figures';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import type { Statements } from './api';
import { isOld, line, oldNote, percent, signOf, type Ctx, type Drawn, type Item } from './block';
import { columns, quarterText, yearText } from './columns';
import { plotsOf } from './plots';
import { choice, splitNote } from './choice';
import { detailSettings } from './settings';
import './statement-messages';
import { figureText, growthAt, kindOf, rowsOf, type Page, type Row } from './statement-rows';
import { valueLines } from './value';

type Drawing = Drawn | 'wait' | 'failed' | null;

const PERIODS = { quarters: 'FQ', years: 'FY', months12: 'TTM' } as const;

/** The server leaves out a row without any figure. */
const newestOf = (values: ReadonlyArray<number | null>): number => values.reduce<number>((at, v, i) => (v === null ? at : i), 0);
const nameOf = (id: string): string => t(`fin.${id}`);

const toggleOpen = (id: string): void => {
  const { open } = detailSettings.get();
  detailSettings.set({ open: open.includes(id) ? open.filter((x) => x !== id) : [...open, id] });
};

/** The value of now against the reports of the last twelve months */
function valuation(c: Ctx): { el: HTMLElement; tick: Drawn['tick'] } | null {
  const stats = c.get('stats');
  if (!stats) return null;
  const v = valueLines(c, stats);
  const cap = c.get('market')?.cap;
  const s = c.get('statements', 'TTM')?.data;
  const last = (id: string): number => s?.rows[id]?.at(-1) ?? NaN;
  const m = c.get('market');
  const lines: HTMLElement[] = [];
  const add = (label: string, value: number, item: Partial<Item> = {}, tip = 'st.value.tip'): void => {
    if (value > 0 && Number.isFinite(value)) lines.push(line(c, { label, value: value.toFixed(2), ...item }, t(tip, { date: s?.ends.at(-1) ?? '' })));
  };
  if (cap && s && s.currency === 'USD' && !isOld(s.ends.at(-1) ?? '')) {
    add(nameOf('PRICE_SALES'), cap / last('TOTAL_REVENUE'), { plots: plotsOf('TTM', 'PRICE_SALES') });
    add(nameOf('PRICE_BOOK'), cap / last('TOTAL_EQUITY'), { plots: plotsOf('TTM', 'PRICE_BOOK') });
    add(nameOf('PRICE_CASH_FLOW'), cap / last('FREE_CASH_FLOW'), { plots: plotsOf('TTM', 'PRICE_CASH_FLOW') });
    const ev = cap + last('NET_DEBT');
    if (Number.isFinite(ev)) lines.push(line(c, { label: t('st.ev'), value: `${formatVolume(ev)} USD`, column: 'ev' }, t('st.value.tip', { date: s.ends.at(-1) ?? '' })));
    if (last('EBITDA') > 0) add(t('st.evEbitda'), ev / last('EBITDA'), { column: 'evEbitda' }, 'st.evEbitda.tip');
    // Only a ratio that rests on the earnings a share: their growth is that of the same figure.
    const grew = last('EARNINGS_PER_SHARE_DILUTED_ONE_YEAR_GROWTH');
    if (m?.pe && !m.peFrom && grew > 0) lines.push(line(c, { label: t('st.peg'), value: (m.pe / grew).toFixed(2), column: 'peg' }, t('st.peg.tip', { growth: percent(grew, 1) })));
  }
  const all = [...v.els, ...lines];
  return all.length > 0 ? { el: h('div', { class: 'dt-lines dt-valuation' }, all), tick: v.tick } : null;
}

/** Income, balance sheet, cash flow and ratios next to each other, with a picture of the row that was picked. */
export function statementsPage(redraw: () => void): (c: Ctx, page: Page) => Drawing {
  const picked: Partial<Record<Page, string>> = {};
  /** How far from the newest each table was scrolled */
  const scrolled = new Map<string, number>();

  return (c, page) => {
    const set = detailSettings.get();
    // What is owned and owed is of a day: it has no twelve months.
    const want = page === 'balance' && set.reports === 'months12' ? 'quarters' : set.reports;
    let got = c.get('statements', PERIODS[want]);
    // Known from any of the answers: a company without quarters has years only.
    const yearly = got?.data?.quarterly === false;
    if (yearly && want !== 'years') got = c.get('statements', 'FY');
    if (got === undefined) return 'wait';
    if (got === null) return 'failed';
    const s = got.data;
    if (!s) return null;
    const mode = yearly ? 'years' : want;
    const periods = !yearly && choice('reports', page === 'balance' ? ['quarters', 'years'] : ['quarters', 'years', 'months12'], mode);
    // The way to a period that has figures stays.
    if (s.ends.length === 0) return { body: [h('div', { class: 'dt-st-tools' }, periods), h('div', { class: 'dt-wait' }, t(`st.why.${s.why ?? 'few'}.${mode}`))], source: s.source };
    const period: FigurePeriod = PERIODS[mode];
    const head = mode === 'years' ? yearText : quarterText;
    const rows = rowsOf(page, s, set.open);
    const chosen = rows.find((r) => r.id === picked[page]) ?? rows[0];
    const now = page === 'ratios' ? valuation(c) : null;
    const amounts = page !== 'ratios';
    return {
      body: [
        now?.el,
        h(
          'div',
          { class: 'dt-st-tools' },
          periods,
          amounts &&
            h('button', { type: 'button', class: `dt-chip${set.growth ? ' on' : ''}`, 'aria-pressed': String(set.growth), tip: t('st.growth.tip'), data: { act: 'growth' }, on: { click: () => detailSettings.set({ growth: !set.growth }) } }, t('st.growth')),
        ),
        oldNote(s.ends.at(-1)),
        chosen ? picture(c, s, chosen, head, period) : h('div', { class: 'dt-wait' }, t('st.none')),
        rows.length > 0 && table(c, s, rows, { head, period, growth: amounts && set.growth, chosen: chosen.id, pick: (id) => ((picked[page] = id), redraw()), place: { from: scrolled.get(page + mode) ?? 0, keep: (x) => scrolled.set(page + mode, x) } }),
        mode !== 'years' && amounts && page !== 'balance' && h('div', { class: 'dt-note' }, t(mode === 'months12' ? 'st.months12' : 'st.derived')),
        page === 'ratios' && h('div', { class: 'dt-note' }, t('st.returns')),
        splitNote(s),
      ],
      source: s.source,
      date: t('det.filed', { date: s.filed.at(-1) ?? '' }),
      tick: now?.tick,
    };
  };
}

const unitOf = (id: string, s: Statements): string => (kindOf(id) === 'money' || kindOf(id) === 'share' ? ` ${s.currency}` : '');

function picture(c: Ctx, s: Statements, row: Row, head: (end: string) => string, period: FigurePeriod): HTMLElement {
  const kind = kindOf(row.id);
  const read = h('div', { class: 'dt-read' });
  const text = (i: number): string => {
    const v = row.values[i];
    if (v === null) return '—';
    const g = kind === 'percent' || kind === 'ratio' ? null : growthAt(s.ends, row.values, i);
    return [`${figureText(kind, v)}${unitOf(row.id, s)}`, g !== null && t('st.against', { change: percent(g, 1) })].filter(Boolean).join(' · ');
  };
  const newest = newestOf(row.values);
  const pick = (n: number | null): void => setText(read, `${nameOf(row.id)}, ${head(s.ends[n ?? newest])}: ${text(n ?? newest)}`);
  pick(null);
  const chart = columns(
    s.ends.map((end, i) => ({ label: head(end), values: [row.values[i]] })),
    { width: Math.max(220, c.width - 24), height: 170, classes: ['s1'], format: (v) => (kind === 'percent' ? `${v}%` : kind === 'money' || kind === 'count' ? formatVolume(v).replace(/\.0+(?=[A-Z]|$)/, '') : String(Number(v.toFixed(2)))), name: nameOf(row.id), pick },
  );
  chart.slots.forEach((el, i) => c.item(el, () => ({ label: `${nameOf(row.id)} ${head(s.ends[i])}`, value: text(i), date: s.ends[i], plots: plotsOf(period, row.id) })));
  return h('div', { class: 'dt-st-picture' }, chart.el, read);
}

interface TableLook {
  head(end: string): string;
  period: FigurePeriod;
  growth: boolean;
  chosen: string;
  pick(id: string): void;
  place: { from: number; keep(x: number): void };
}

function table(c: Ctx, s: Statements, rows: Row[], o: TableLook): HTMLElement {
  const nameCell = (r: Row): HTMLElement => {
    const fold = r.open !== undefined && h('button', { type: 'button', class: `dt-fold${r.open ? ' open' : ''}`, 'aria-expanded': String(r.open), 'aria-label': t('st.parts', { name: nameOf(r.id) }), on: { click: () => toggleOpen(r.id) } }, icon('chevron-right'));
    const name = h('button', { type: 'button', class: 'dt-row-name', 'aria-pressed': String(r.id === o.chosen), tip: t('st.show'), data: { row: r.id }, on: { click: () => o.pick(r.id) } }, nameOf(r.id));
    const i = newestOf(r.values);
    const el = h('th', { scope: 'row', class: r.part ? 'part' : '' }, h('span', { class: 'dt-row' }, fold, name));
    return c.item(el, () => ({ label: `${nameOf(r.id)} ${o.head(s.ends[i])}`, value: figureText(kindOf(r.id), r.values[i] as number), date: s.ends[i], plots: plotsOf(o.period, r.id) }));
  };
  const cell = (r: Row, v: number | null, i: number): HTMLElement => {
    if (v === null) return h('td', null, '—');
    const g = o.growth ? growthAt(s.ends, r.values, i) : null;
    const text = figureText(kindOf(r.id), v);
    const el = h('td', null, text, o.growth && h('small', { class: signOf(g ?? 0) }, g === null ? '—' : percent(g, 1)));
    return c.item(el, () => ({ label: `${nameOf(r.id)} ${o.head(s.ends[i])}`, value: text, date: s.ends[i], plots: plotsOf(o.period, r.id) }));
  };
  const wrap = h(
    'div',
    { class: 'dt-scroll dt-sheet dt-statement' },
    h(
      'table',
      null,
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, s.currency), s.ends.map((end, i) => h('th', { scope: 'col', tip: t('st.period.tip', { end, filed: s.filed[i] }) }, o.head(end))))),
      h('tbody', null, rows.map((r) => h('tr', { class: r.id === o.chosen ? 'on' : '' }, nameCell(r), r.values.map((v, i) => cell(r, v, i))))),
    ),
  );
  const end = (): number => wrap.scrollWidth - wrap.clientWidth;
  requestAnimationFrame(() => {
    // The names take what is left beside whole periods: none is half hidden behind them at the newest end.
    const [names, ...periods] = [...wrap.querySelectorAll<HTMLElement>('thead th')].map((x) => x.getBoundingClientRect().width); // whole pixels would add up to some too few
    if (end() > 0) {
      let rest = wrap.clientWidth - names;
      for (const w of periods.reverse()) {
        if (w > rest) break;
        rest -= w;
      }
      const first = wrap.querySelector<HTMLElement>('thead th');
      if (first && rest > 0) first.style.minWidth = `${names + rest}px`;
    }
    wrap.scrollLeft = end() - o.place.from;
    wrap.addEventListener('scroll', () => o.place.keep(end() - wrap.scrollLeft), { passive: true });
  });
  return wrap;
}
