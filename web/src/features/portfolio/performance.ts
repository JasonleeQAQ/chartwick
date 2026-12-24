import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { monthName } from '../../core/time';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone, setText } from '../../ui/dom';
import { money, ratio, tone } from '../strategy/format';
import { segments } from '../strategy/parts';
import { createPlot, legendOf, type PlotData } from '../strategy/plot';
import { getLook, PLOTS, type PlotKind } from './desk';
import type { Row } from './live';
import { fill } from './fill';
import { gapText, ratesOf } from './notes';
import { part } from './text';
import { SPANS, type Report, type Span, type Year } from './types';
import type { Scene, TabView } from './view';

const LINE = '--st-equity';
const OTHER = '--st-hold';
const FALL = '--down';

interface Picture {
  data: PlotData;
  legend: Array<{ label: string; color: string }>;
}

/** The days of a span; what was before them is its beginning, 0 percent. */
export function pictureOf(r: Report, span: Span, kind: PlotKind): Picture {
  const { t: days, value, invested, growth, benchmark } = r.series;
  // "All" begins before the first day, the others with the close of the day they are measured from.
  const begin = span.id === 'All' ? 0 : Math.max(0, days.indexOf(span.from));
  const seen = days.slice(begin);
  const own = t('pf.plot.own');
  const other = r.benchmark ? shortSymbol(r.benchmark.symbol) : '';
  const rebased = (list: ReadonlyArray<number | null>): Array<number | null> => {
    const base = span.id === 'All' ? 1 : (list[begin] ?? null);
    return list.slice(begin).map((v) => (v === null || base === null || base === 0 ? null : (v / base - 1) * 100));
  };
  const label = (i: number): string => seen[i]?.slice(0, 7) ?? '';
  const one = (series: Array<{ label: string; color: string; y: Array<number | null>; fill?: string }>, format: (v: number | null) => string, axis?: (v: number) => string, zero = false): Picture => ({
    legend: series.map(({ label: name, color }) => ({ label: name, color })),
    data: {
      n: seen.length,
      label,
      panes: [{ share: 1, zero, ...(axis ? { format: axis } : {}), series: series.map((s) => ({ ...s, kind: 'line' as const, dots: seen.length < 2 })) }],
      tip: (i) => ({ title: seen[i] ?? '', rows: series.map((s) => ({ label: s.label, value: format(s.y[i]), color: s.color })) }),
    },
  });
  const percent = (v: number | null): string => part(v === null ? null : v / 100);
  const axis = (v: number): string => `${Number(v.toFixed(2))}%`.replace('-', '−');
  if (kind === 'value') {
    const cur = (v: number | null): string => (v === null ? '—' : `${money(v)} ${r.currency}`);
    return one([{ label: t('pf.col.value'), color: LINE, y: value.slice(begin) }, { label: t('pf.invested'), color: OTHER, y: invested.slice(begin) }], cur);
  }
  const mine = rebased(growth);
  if (kind === 'fall') {
    let top = span.id === 'All' ? 0 : (mine[0] ?? 0);
    return one([{ label: t('pf.plot.fall'), color: FALL, y: mine.map((v) => (v === null ? null : ((top = Math.max(top, v)), ((100 + v) / (100 + top) - 1) * 100))) }], percent, axis, true);
  }
  const lines = [{ label: own, color: LINE, y: mine }];
  if (r.benchmark?.known && benchmark.length > 0) lines.push({ label: other, color: OTHER, y: rebased(benchmark) });
  return one(lines, percent, axis, true);
}

/** The holding that has gained most of what was put in, and the one that has least */
export function extremes(rows: readonly Row[]): { best: Row | null; worst: Row | null } {
  const list = rows.filter((x) => x.totalPart !== null).sort((a, b) => (b.totalPart as number) - (a.totalPart as number));
  return { best: list[0] ?? null, worst: list.length > 1 ? list[list.length - 1] : null };
}

export function createPerformance(): TabView {
  let scene: Scene | null = null;
  let sig = '';
  const plot = createPlot({ label: t('pf.tab.performance') });
  const picks = h('div', { class: 'pf-picks' });
  const legend = h('div');
  const tiles = h('div', { class: 'pf-tiles' });
  const table = h('div', { class: 'gr-table pf-years' });
  const income = h('div', { class: 'pf-income' });
  const notes = h('div', { class: 'pf-notes' });
  const ends = h('p', { class: 'gr-muted', data: { note: 'ends' }, hidden: true });
  const box = h('section', { class: 'gr-box pf-plot', 'aria-label': t('pf.tab.performance') }, legend, plot.el, ends);
  const none = h('p', { class: 'pf-none', hidden: true });
  const pane = h('div', { class: 'gr-scroll pf-scroll', tabIndex: -1 }, picks, box, none, tiles, table, income, notes);
  const target = (el: Element, title: string): void =>
    void menuTarget(el, (p) => {
      const cell = p.el.closest<HTMLElement>('[data-copy]');
      return { target: 'portfolio.chart', title, data: { portfolio: scene?.id, text: cell?.dataset.copy } };
    });
  target(pane, t('pf.tab.performance'));

  const tile = (id: string, value: string, cls = '', more = '', tip = t(`pf.fig.${id}.tip`)): HTMLElement =>
    h('div', { class: 'pf-tile', tip: tip === `pf.fig.${id}.tip` ? undefined : tip, data: { tile: id, copy: value } }, h('span', null, t(`pf.fig.${id}`)), h('b', { class: cls }, value), h('small', { class: 'muted' }, more));

  const drawTiles = (s: Scene, r: Report, x: Span): void => {
    const { best, worst } = extremes(s.rows);
    const year = (v: number | null): string => (v === null ? '' : t('pf.fig.year', { value: part(v) }));
    const of = (row: Row | null): [string, string, string] => (row ? [shortSymbol(row.h.symbol), '', part(row.totalPart)] : ['—', '', '']);
    // A figure that is not there says why.
    const gone = r.broken && r.broken > x.from ? t('pf.fig.broken', { date: r.broken }) : '';
    const few = gone || t('pf.fig.few');
    tiles.replaceChildren(
      tile('return', part(x.return), tone(x.return), x.return === null ? gone || t('pf.fig.none') : year(x.yearly)),
      tile('money', part(x.money), tone(x.money), x.money === null ? t(x.days > 0 ? 'pf.fig.noRate' : 'pf.fig.oneDay') : year(x.moneyYear)),
      tile('benchmark', part(x.benchmark), tone(x.benchmark), r.benchmark ? (x.benchmark === null ? t('pf.note.noBenchmark', { symbol: shortSymbol(r.benchmark.symbol) }) : shortSymbol(r.benchmark.symbol)) : t('pf.benchmark.none')),
      tile('gain', money(x.gain, true), tone(x.gain), r.currency),
      tile('fall', part(x.fall?.depth ?? (x.return === null ? null : 0)), tone(x.fall?.depth), x.fall ? t(x.fall.end ? 'pf.fall.over' : 'pf.fall.open', { peak: x.fall.peak, bottom: x.fall.bottom, end: x.fall.end }) : x.return === null ? gone || t('pf.fig.none') : ''),
      tile('deviation', part(x.deviation, false), '', x.deviation === null ? few : t('pf.fig.perYear', { n: x.perYear })),
      tile('sharpe', ratio(x.sharpe, 2), '', x.sharpe === null ? few : t('pf.fig.riskFree', { rate: s.data.riskFree })),
      tile('sortino', ratio(x.sortino ?? null, 2), '', (x.sortino ?? null) === null ? few : t('pf.fig.riskFree', { rate: s.data.riskFree })),
      tile('beta', ratio(x.beta ?? null, 2), '', !r.benchmark ? t('pf.benchmark.none') : (x.beta ?? null) === null ? (r.benchmark.known ? few : t('pf.note.noBenchmark', { symbol: shortSymbol(r.benchmark.symbol) })) : shortSymbol(r.benchmark.symbol)),
      tile('best', ...of(best)),
      tile('worst', ...of(worst)),
    );
  };

  const drawYears = (years: readonly Year[], other: string): void => {
    const cell = (v: number | null, name: string): HTMLElement => h('td', { class: tone(v), data: v === null ? {} : { copy: part(v), cell: name } }, v === null ? '' : part(v));
    table.replaceChildren(
      h(
        'table',
        null,
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('pf.year')), Array.from({ length: 12 }, (_, m) => h('th', { scope: 'col' }, monthName(m))), h('th', { scope: 'col' }, t('pf.year.total')), other ? h('th', { scope: 'col' }, other) : null)),
        h('tbody', null, years.map((y) => h('tr', { data: { year: String(y.year) } }, h('th', { scope: 'row' }, y.year), y.months.map((v, m) => cell(v, String(m + 1))), cell(y.total, 'total'), other ? cell(y.benchmark, 'benchmark') : null))),
      ),
    );
  };

  const drawIncome = (r: Report): void => {
    const years = r.income ?? [];
    const cell = (v: number, name: string): HTMLElement => h('td', { class: tone(v), data: v === 0 ? {} : { copy: money(v, true), cell: name } }, v === 0 ? '' : money(v));
    income.replaceChildren(
      ...(years.length === 0
        ? []
        : [
            h('h3', null, t('pf.income.title', { currency: r.currency })),
            h(
              'div',
              { class: 'gr-table pf-incomes' },
              h(
                'table',
                null,
                h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('pf.year')), Array.from({ length: 12 }, (_, m) => h('th', { scope: 'col' }, monthName(m))), h('th', { scope: 'col' }, t('pf.year.total')))),
                h('tbody', null, years.map((y) => h('tr', { data: { income: String(y.year) } }, h('th', { scope: 'row' }, y.year), y.months.map((v, m) => cell(v, String(m + 1))), cell(y.total, 'total')))),
              ),
            ),
          ]),
    );
  };

  /** What the figures do not say by themselves */
  const drawNotes = (r: Report): void => {
    const b = r.benchmark;
    const missing = Math.max(0, r.gaps.length - 100) + (r.moreGaps ?? 0);
    const lines = [
      t(r.cash ? 'pf.note.cash' : 'pf.note.noCash'),
      b && !b.known && t('pf.note.noBenchmark', { symbol: shortSymbol(b.symbol) }),
      b?.known && t(b.converted ? 'pf.note.converted' : b.currency && b.currency !== r.currency ? 'pf.note.unconverted' : 'pf.note.benchmark', { symbol: b.name || shortSymbol(b.symbol), currency: b.converted ? r.currency : b.currency, dividends: t(b.total ? 'pf.note.with' : 'pf.note.without') }),
      r.broken && t('pf.note.broken', { date: r.broken }),
      ...ratesOf(r),
    ].filter((x): x is string => Boolean(x));
    notes.replaceChildren(
      ...[
        h('h3', null, t('pf.notes.gaps')),
        r.gaps.length > 0 ? h('ul', { data: { gaps: String(r.gaps.length) } }, r.gaps.slice(0, 100).map((g) => h('li', null, gapText(g))), missing > 0 && h('li', null, t('pf.notes.more', { n: missing }))) : h('p', { class: 'muted' }, t('pf.gap.no')),
        h('h3', null, t('pf.note.title')),
        h('ul', null, lines.map((x) => h('li', null, x))),
      ],
    );
  };

  const spanOf = (r: Report): Span | undefined => r.spans.find((x) => x.id === getLook().span) ?? r.spans.find((x) => x.id === 'All');
  return {
    el: h('div', { class: 'pf-pane' }, pane),
    draw(s) {
      scene = s;
      const r = s.report;
      const x = r && spanOf(r);
      const look = getLook();
      const spans = SPANS.filter((id) => !r || r.spans.some((y) => y.id === id));
      fill(picks, JSON.stringify([spans, x?.id, look]), () => [
        segments({ label: t('pf.span'), items: spans.map((id) => ({ id, title: t(`pf.span.${id}`) })), value: x?.id ?? look.span, onPick: (id) => commands.run('portfolio.span', id) }),
        segments({ label: t('pf.plot'), items: PLOTS.map((id) => ({ id, title: t(`pf.plot.${id}`) })), value: look.plot, onPick: (id) => commands.run('portfolio.plot', id) }),
      ]);
      const has = Boolean(r && x);
      box.hidden = tiles.hidden = table.hidden = income.hidden = notes.hidden = !has;
      none.hidden = has;
      if (!r || !x) return void (sig = ''), setText(none, t(r ? 'pf.txs.none' : 'pf.reading'));
      const { best, worst } = extremes(s.rows);
      const key = JSON.stringify([r.rev, r.asOf, x.id, look.plot, isPhone(), s.data.riskFree, part(best?.totalPart), part(worst?.totalPart), best?.h.symbol, worst?.h.symbol]);
      if (key === sig) return;
      sig = key;
      const p = pictureOf(r, x, look.plot);
      legend.replaceChildren(legendOf(p.legend));
      plot.el.style.height = isPhone() ? '220px' : '300px';
      plot.set(p.data);
      ends.hidden = !r.broken || look.plot === 'value' || r.broken <= x.from;
      setText(ends, r.broken ? t('pf.plot.ends', { date: r.broken }) : '');
      drawTiles(s, r, x);
      drawYears(r.years, r.benchmark?.known ? shortSymbol(r.benchmark.symbol) : '');
      drawIncome(r);
      drawNotes(r);
    },
    shown: {
      title: t('pf.tab.performance'),
      image: () => plot.image(),
      table: () => {
        const r = scene?.report;
        return {
          head: [t('pf.col.date'), t('pf.col.value'), t('pf.invested'), t('pf.plot.growth'), r?.benchmark?.symbol ?? ''],
          rows: (r?.series.t ?? []).map((day, i) => [day, r?.series.value[i] ?? null, r?.series.invested[i] ?? null, r?.series.growth[i] ?? null, r?.series.benchmark[i] ?? null]),
        };
      },
    },
    destroy: () => plot.destroy(),
  };
}
