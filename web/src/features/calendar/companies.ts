import type { CorporateEvent } from '../../chart/events/source';
import { commands } from '../../core/commands';
import { formatVolume, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { store } from '../../core/store';
import { isAbort } from '../../net/api';
import { watchlists } from '../../panels/watchlist/service';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { openMenu } from '../../ui/menu';
import { getCompanies, type CompaniesReply, type CompanyRow } from './api';
import { perShare } from './figures';
import type { CompanyData } from './menus';
import { ageOf, Again, counted, dayHead, groupBy, isoToday, none, pause, pill, redraw, trouble, type Frame, type Sheet, type Table } from './parts';
import { view } from './state';
import { dateText, dayText, monthText } from './week';

const number = (v: number | undefined): string => (v === undefined ? '—' : perShare(v));
const surprise = (e: CorporateEvent): string => (e.surprise === undefined ? '—' : `${e.surprise > 0 ? '+' : ''}${e.surprise.toFixed(2)}%`);

const newYork = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' });

/** When the results were filed, as the time in New York and what that says about the hours of the market. */
export const filedText = (at: number): { time: string; when: 'before' | 'during' | 'after' } => {
  const time = newYork.format(at * 1000);
  return { time, when: time < '09:30' ? 'before' : time < '16:00' ? 'during' : 'after' };
};
const filedTag = (at: number): HTMLElement => {
  const { time, when } = filedText(at);
  return h('em', { class: 'cal-guess filed', tip: t(`cal.filed.${when}`, { time }) }, time);
};

export type Coming = NonNullable<CompanyRow['next']> & { symbol: string };
export type Past = CorporateEvent & { symbol: string };

/** Reports to come, the next first; a date that went by without a report is no date any more. */
export const comingOf = (list: readonly CompanyRow[], today: string): Coming[] =>
  list
    .filter((c) => c.next && c.next.date >= today)
    .map((c) => ({ symbol: c.symbol, ...(c.next as NonNullable<CompanyRow['next']>) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.symbol < b.symbol ? -1 : 1));

/** What is over, the newest first */
export const pastOf = (list: readonly CompanyRow[], of: 'reports' | 'splits', today: string, from = ''): Past[] =>
  list
    .flatMap((c) => (c[of] ?? []).map((e) => ({ ...e, symbol: c.symbol })))
    .filter((e) => !e.expected && e.date <= today && e.date >= from)
    .sort((a, b) => (a.date > b.date ? -1 : a.date < b.date ? 1 : a.symbol < b.symbol ? -1 : 1));

const yearAgo = (today: string): string => `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;


/** Reports or splits of the companies in the watchlists. */
export function createCompanies(f: Frame, of: 'reports' | 'splits'): Sheet {
  let last: CompaniesReply | null = null;
  let asking: AbortController | null = null;
  let failed = '';
  /** Reports to come, or those that were */
  let side: 'next' | 'past' = of === 'splits' ? 'past' : 'next';
  const el = h('div', { class: 'cal-list', role: 'table' });
  const sides = (['next', 'past'] as const).map(
    (x) =>
      [
        x,
        h('button', { type: 'button', class: 'cal-part', data: { side: x }, on: { click: () => {
          side = x;
          draw();
          if (el.parentElement) el.parentElement.scrollTop = 0;
        } } }, t(x === 'next' ? 'cal.coming' : 'cal.reported')),
      ] as const,
  );
  const lists = pill('list', 'cal.list', (a) =>
    openMenu(a, [{ label: 'cal.list.all', checked: view.get().list === '', run: () => view.set({ list: '' }) }, 'separator', ...watchlists.all().map((w) => ({ label: w.name || 'watch.unnamed', checked: view.get().list === w.id, run: () => view.set({ list: w.id }) }))], { sheet: true, title: t('cal.list') }),
  );
  /** A list that was deleted meanwhile is no filter. */
  const listNow = (): string => (watchlists.all().some((w) => w.id === view.get().list) ? view.get().list : '');
  let asked = listNow();

  const nameOf = (symbol: string): string => last?.names?.[symbol]?.name ?? '';
  const capOf = (symbol: string): string => {
    const cap = last?.names?.[symbol]?.cap;
    return cap === undefined ? '—' : formatVolume(cap);
  };
  const row = (id: string, symbol: string, cells: Array<[string, string, string?]>, data: Omit<CompanyData, 'symbol' | 'price' | 'text'> & { text: string }, date: string, tag?: HTMLElement): HTMLElement => {
    const open = (): void => void commands.run('markets.chart', { symbol });
    const r = h(
      'div',
      { class: `cal-row co-row ${of} ${side}`, role: 'row', tabIndex: 0, data: { id, symbol }, on: { click: open, keydown: (ev) => ev.key === 'Enter' && open() } },
      h('span', { class: 'cal-cell date', role: 'cell' }, date, tag),
      h('span', { class: 'cal-cell who', role: 'cell' }, h('b', null, shortSymbol(symbol)), h('span', null, nameOf(symbol))),
      cells.map(([c, text, cls = '']) => h('span', { class: `cal-cell num ${c} ${cls}`, role: 'cell', data: { label: t(`cal.col.${c}`) } }, text)),
    );
    menuTarget(r, () => ({ target: 'calendar.company', title: [shortSymbol(symbol), nameOf(symbol)].filter(Boolean).join(' · '), data: { ...data, symbol, price: last?.names?.[symbol]?.price, text: [shortSymbol(symbol), nameOf(symbol), data.text].filter(Boolean).join(' · ') } satisfies CompanyData }));
    return r;
  };
  const head = (cells: string[]): HTMLElement => h('div', { class: `cal-row co-row ${of} ${side} cal-head`, role: 'row' }, h('span', { class: 'cal-cell date', role: 'columnheader' }, t('cal.col.date')), h('span', { class: 'cal-cell who', role: 'columnheader' }, t('cal.col.company')), cells.map((c) => h('span', { class: `cal-cell num ${c}`, role: 'columnheader' }, t(`cal.col.${c}`))));
  const reports = (today: string): Array<Node | false> => {
    const companies = last?.companies ?? [];
    const waiting = Boolean(last?.left);
    if (side === 'past') return past(pastOf(companies, 'reports', today, yearAgo(today)), waiting);
    const coming = comingOf(companies, today);
    if (coming.length === 0) return [!waiting && none(t('cal.coming.none'))];
    return [
      head(['epsForecast', 'cap']),
      ...groupBy(coming, (c) => c.date).flatMap(([day, list]) => [
        dayHead(day, dayText(day, Number(today.slice(0, 4))), list.length),
        ...list.map((c) =>
          row(
            `next ${c.symbol}`,
            c.symbol,
            [['epsForecast', number(c.forecast)], ['cap', capOf(c.symbol)]],
            { next: c.date > today ? { date: c.date, what: 'report' } : undefined, text: `${c.date}${c.guessed ? ` (${t('cal.guessed')})` : ''}` },
            dateText(c.date),
            c.guessed ? h('em', { class: 'cal-guess', tip: t('cal.guessed.tip') }, t('cal.guessed')) : undefined,
          ),
        ),
      ]),
    ];
  };
  const past = (list: readonly Past[], waiting: boolean): Array<Node | false> => {
    if (list.length === 0) return [!waiting && none(t('cal.reported.none'))];
    return [
      head(['period', 'eps', 'epsForecast', 'surprise', 'cap']),
      ...groupBy(list, (e) => e.date.slice(0, 7)).flatMap(([month, list]) => [
        dayHead(month, monthText(month), list.length),
        ...list.map((e) =>
          row(
            `${e.symbol} ${e.date}`,
            e.symbol,
            [['period', e.period ?? '—'], ['eps', number(e.eps)], ['epsForecast', number(e.forecast)], ['surprise', surprise(e), e.surprise ? (e.surprise > 0 ? 'up' : 'down') : ''], ['cap', capOf(e.symbol)]],
            { text: [e.date, e.period, `${t('cal.col.eps')} ${number(e.eps)}`, e.forecast !== undefined && `${t('cal.col.epsForecast')} ${number(e.forecast)}`].filter(Boolean).join(' · ') },
            dateText(e.date),
            e.filedAt ? filedTag(e.filedAt) : undefined,
          ),
        ),
      ]),
    ];
  };
  const splits = (today: string): Array<Node | false> => {
    const past = pastOf(last?.companies ?? [], 'splits', today);
    if (past.length === 0) return [!last?.left && none(t('cal.splits.none'))];
    return [h('p', { class: 'cal-hint' }, t('cal.splits.past')), head(['ratio']), ...groupBy(past, (e) => e.date.slice(0, 4)).flatMap(([year, list]) => [dayHead(year, year, list.length), ...list.map((e) => row(`${e.symbol} ${e.date}`, e.symbol, [['ratio', e.ratio ?? '—']], { text: `${e.date} · ${e.ratio ?? ''}` }, dateText(e.date)))])];
  };

  function draw(): void {
    sides.forEach(([x, b]) => {
      b.classList.toggle('on', x === side);
      b.setAttribute('aria-pressed', String(x === side));
    });
    lists.set(listNow() ? t(watchlists.get(listNow())?.name || 'watch.unnamed') : '');
    if (!last) return redraw(el, [failed === '' && none(t('cal.loading'))]);
    const { total, left = 0 } = last;
    f.say(trouble(last, last.companies.length === 0));
    f.status.plain(left > 0 ? t('cal.companies.left', { done: total - left, n: total }) : counted('cal.companies', total, { source: ageOf(Math.max(0, ...last.companies.map((c) => c.asOf))) }));
    if (total === 0) return redraw(el, [none(t('cal.companies.none'))]);
    const rows = of === 'reports' ? reports(isoToday()) : splits(isoToday());
    redraw(el, [...rows, left > 0 && last.companies.length === 0 && none(t('cal.loading'))]);
  }

  const load = (): void => {
    asking?.abort();
    const own = (asking = new AbortController());
    getCompanies(asked, own.signal).then(
      (r) => {
        if (own.signal.aborted) return;
        failed = '';
        last = r;
        draw();
        again.in(r.left && r.state === 'ok' ? 4_000 : pause(r));
      },
      (err: Error) => {
        if (own.signal.aborted || isAbort(err)) return;
        failed = t('cal.failed', { error: err.message });
        f.say(failed);
        draw();
        again.in(60_000);
      },
    );
  };
  const again = new Again(load);
  const off = [
    view.on(() => {
      if (listNow() === asked) return;
      asked = listNow();
      last = null;
      draw();
      load();
    }),
    store.subscribe((s) => s.watchlists, () => again.in(500)),
  ];
  draw();
  load();
  return {
    el,
    tools: [...(of === 'reports' ? [h('div', { class: 'cal-parts' }, sides.map(([, b]) => b))] : []), lists.el],
    refresh: load,
    table: (): Table => {
      const today = isoToday();
      const companies = last?.companies ?? [];
      if (of === 'splits') return { name: 'splits', head: ['date', 'symbol', 'company', 'ratio'].map((c) => t(`cal.col.${c}`)), rows: pastOf(companies, 'splits', today).map((e) => [e.date, shortSymbol(e.symbol), nameOf(e.symbol), e.ratio ?? '']) };
      return {
        name: `${side === 'next' ? 'expected-earnings' : 'earnings'}-${today}`,
        head: ['date', 'symbol', 'company', 'period', 'eps', 'epsForecast', 'surprise'].map((c) => t(`cal.col.${c}`)),
        rows:
          side === 'next'
            ? comingOf(companies, today).map((c) => [c.guessed ? `${c.date} (${t('cal.guessed')})` : c.date, shortSymbol(c.symbol), nameOf(c.symbol), '', '', c.forecast === undefined ? '' : number(c.forecast), ''])
            : pastOf(companies, 'reports', today, yearAgo(today)).map((e) => [e.date, shortSymbol(e.symbol), nameOf(e.symbol), e.period ?? '', e.eps === undefined ? '' : number(e.eps), e.forecast === undefined ? '' : number(e.forecast), e.surprise === undefined ? '' : surprise(e)]),
      };
    },
    destroy: () => {
      off.forEach((x) => x());
      again.destroy();
      asking?.abort();
    },
  };
}
