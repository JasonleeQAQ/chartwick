import { commands } from '../../core/commands';
import { formatPrice, formatVolume, shortSymbol } from '../../core/format';
import { getLang, t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { store } from '../../core/store';
import { isAbort } from '../../net/api';
import { watchlists } from '../../panels/watchlist/service';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { openMenu } from '../../ui/menu';
import { getDividends, type CalendarState, type DividendRow } from './api';
import { perShare } from './figures';
import type { CompanyData } from './menus';
import { ageOf, Again, countBy, counted, dayHead, dayStrip, groupBy, isoToday, isSilent, none, nowSec, pause, pill, redraw, resetPill, trouble, weekNav, type Frame, type Sheet } from './parts';
import { CAPS, view, zoneNow } from './state';
import { addDays, dateAt, dateText, dayText } from './week';

/** A year's dividends against the price, in percent; not for special ones, which do not come again. */
export function yieldOf(d: Pick<DividendRow, 'amount' | 'yearly' | 'price' | 'special'>): number | null {
  return d.amount && d.yearly && d.price && !d.special ? ((d.amount * d.yearly) / d.price) * 100 : null;
}

export const amountText = (v: number): string => perShare(v, 6);
const nameOf = (d: DividendRow): string => (getLang() === 'zh' ? d.name || d.company : d.company || d.name) || '';
const oftenText = (d: DividendRow): string => (d.special ? t('cal.special') : !d.yearly ? '' : [1, 2, 4, 12].includes(d.yearly) ? t(`cal.often.${d.yearly}`) : t('cal.often.n', { n: d.yearly }));
const capText = (v: number): string => (v === 0 ? t('cal.cap.any') : `≥ ${formatVolume(v)}`);

const COLUMNS = ['symbol', 'amount', 'yield', 'often', 'record', 'paid', 'price', 'cap'] as const;
type Column = (typeof COLUMNS)[number];

/** Ex-dates of US shares and funds, a week at a time. */
export function createDividends(f: Frame): Sheet {
  let last: (CalendarState & { list: DividendRow[] }) | null = null;
  let asking: AbortController | null = null;
  let failed = '';
  const kept = (f.kept ?? {}) as { monday?: string; day?: string; query?: string };
  let query = kept.query ?? '';
  const el = h('div', { class: 'cal-list', role: 'table' });
  const days = dayStrip(() => {
    draw();
    if (el.parentElement) el.parentElement.scrollTop = 0;
  }, kept.day);
  const nav = weekNav(() => {
    days.clear();
    last = null;
    draw();
    load();
  }, kept.monday);
  const type = debounce((q: string) => {
    query = q.trim().toLowerCase();
    draw();
  }, 150);
  const search = h('input', { class: 'field mk-search', type: 'search', value: query, placeholder: t('cal.search'), 'aria-label': t('cal.search'), autocomplete: 'off', spellcheck: false, on: { input: () => type(search.value) } });
  const mine = h('button', { type: 'button', class: 'mk-pill', data: { act: 'mine' }, on: { click: () => view.set({ mine: !view.get().mine }) } }, t('cal.mine'));
  const cap = pill('cap', 'cal.cap', (a) => void openMenu(a, CAPS.map((v) => ({ label: capText(v), checked: view.get().cap === v, run: () => view.set({ cap: v }) })), { sheet: true, title: t('cal.cap') }));
  const reset = resetPill();

  const text: Record<Column, (d: DividendRow) => string> = {
    symbol: (d) => shortSymbol(d.symbol),
    amount: (d) => (d.amount === undefined ? '—' : `${amountText(d.amount)}${d.currency && d.currency !== 'USD' ? ` ${d.currency}` : ''}`),
    yield: (d) => {
      const y = yieldOf(d);
      return y === null ? '—' : `${y.toFixed(2)}%`;
    },
    often: (d) => oftenText(d) || '—',
    record: (d) => dateText(d.record, year()) || '—',
    paid: (d) => dateText(d.paid, year()) || '—',
    price: (d) => (d.price === undefined ? '—' : formatPrice(d.price, 2)),
    cap: (d) => (d.cap === undefined ? '—' : formatVolume(d.cap)),
  };
  const year = (): number => Number(nav.monday().slice(0, 4));

  const row = (d: DividendRow): HTMLElement => {
    const r = h(
      'div',
      { class: `cal-row div-row${d.ex < isoToday() ? ' past' : ''}`, role: 'row', tabIndex: 0, data: { id: `${d.symbol} ${d.ex}`, symbol: d.symbol }, on: { click: () => commands.run('markets.chart', { symbol: d.symbol }), keydown: (ev) => ev.key === 'Enter' && commands.run('markets.chart', { symbol: d.symbol }) } },
      h('span', { class: 'cal-cell who', role: 'cell' }, h('b', null, shortSymbol(d.symbol)), h('span', null, nameOf(d))),
      COLUMNS.slice(1).map((c) => h('span', { class: `cal-cell num ${c}`, role: 'cell', data: { label: t(`cal.col.${c}`) } }, text[c](d))),
    );
    menuTarget(r, () => ({
      target: 'calendar.company',
      title: `${shortSymbol(d.symbol)} · ${nameOf(d)}`,
      data: { symbol: d.symbol, price: d.price, text: [shortSymbol(d.symbol), nameOf(d), `${t('cal.col.ex')} ${d.ex}`, `${t('cal.col.amount')} ${text.amount(d)}`, d.paid && `${t('cal.col.paid')} ${d.paid}`].filter(Boolean).join(' · '), next: d.ex > isoToday() ? { date: d.ex, what: 'ex' } : undefined } satisfies CompanyData,
    }));
    return r;
  };

  const shown = (): DividendRow[] => ofWeek().filter((d) => days.day() === '' || d.ex === days.day());
  const ofWeek = (): DividendRow[] => {
    const v = view.get();
    const own = v.mine ? new Set(watchlists.all().flatMap((w) => watchlists.symbols(w.id))) : null;
    return (last?.list ?? [])
      .filter((d) => (!own || own.has(d.symbol)) && (v.cap === 0 || (d.cap ?? 0) >= v.cap) && (query === '' || [shortSymbol(d.symbol), d.name, d.company].some((x) => x?.toLowerCase().includes(query))))
      .sort((a, b) => (a.ex < b.ex ? -1 : a.ex > b.ex ? 1 : (b.cap ?? 0) - (a.cap ?? 0) || (a.symbol < b.symbol ? -1 : 1)));
  };

  function draw(): void {
    const v = view.get();
    nav.draw();
    mine.classList.toggle('on', v.mine);
    mine.setAttribute('aria-pressed', String(v.mine));
    cap.set(v.cap === 0 ? '' : capText(v.cap));
    reset.hidden = !v.mine && v.cap === 0;
    if (!last) return redraw(el, [failed === '' && none(t('cal.loading'))]);
    const list = shown();
    f.say(failed || trouble(last, last.list.length === 0));
    if (isSilent(last, last.list)) return f.status.plain(''), redraw(el, []);
    f.status.plain(counted('cal.count', list.length, { source: getLang() === 'zh' ? '东方财富' : 'Eastmoney', time: ageOf(last.asOf) }) + (last.more ? ` · ${t('cal.reading')}` : ''));
    const strip = days.el(nav.monday(), countBy(ofWeek(), (d) => d.ex));
    if (list.length === 0) {
      const old = nav.monday() < addDays(dateAt(nowSec(), zoneNow()), -31);
      return redraw(el, [days.day() !== '' && strip, none(t(last.list.length > 0 ? 'cal.dividends.none' : last.more ? 'cal.loading' : old ? 'cal.dividends.range' : 'cal.dividends.none.week'), last.list.length > 0 && !reset.hidden)]);
    }
    redraw(el, [
      strip,
      h('div', { class: 'cal-row div-row cal-head', role: 'row' }, h('span', { class: 'cal-cell who', role: 'columnheader' }, t('cal.col.company')), COLUMNS.slice(1).map((c) => h('span', { class: `cal-cell num ${c}`, role: 'columnheader' }, t(`cal.col.${c}`)))),
      ...groupBy(list, (d) => d.ex).flatMap(([day, rows]) => [dayHead(day, dayText(day), rows.length), ...rows.map(row)]),
    ]);
  }

  const load = (): void => {
    asking?.abort();
    const own = (asking = new AbortController());
    getDividends(nav.monday(), addDays(nav.monday(), 6), own.signal).then(
      (r) => {
        if (own.signal.aborted) return;
        failed = '';
        last = r;
        draw();
        again.in(pause(r));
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
  const off = [view.on(draw), store.subscribe((s) => s.watchlists, () => view.get().mine && draw())];
  draw();
  load();
  return {
    el,
    tools: [nav.el, search, mine, cap.el, reset],
    refresh: load,
    keep: () => ({ monday: nav.monday(), day: days.day(), query }),
    show: (at) => nav.go(dateAt(at, zoneNow())),
    table: () => ({
      name: `dividends-${days.day() || nav.monday()}`,
      head: ['ex', 'symbol', 'company', ...COLUMNS.slice(1)].map((c) => t(`cal.col.${c}`)),
      rows: shown().map((d) => [d.ex, shortSymbol(d.symbol), nameOf(d), text.amount(d), text.yield(d), oftenText(d), d.record ?? '', d.paid ?? '', text.price(d), d.cap === undefined ? '' : String(d.cap)]),
    }),
    destroy: () => {
      off.forEach((x) => x());
      type.cancel();
      again.destroy();
      asking?.abort();
    },
  };
}
