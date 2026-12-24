import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { store } from '../../core/store';
import { workspace } from '../../layout/workspace';
import { isAbort } from '../../net/api';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { symbolLogo } from '../../ui/symbol-logo';
import { getCompanies, type CompaniesReply } from '../calendar/api';
import '../calendar/calendar.css';
import { comingOf, pastOf, type Coming, type Past } from '../calendar/companies';
import { perShare } from '../calendar/figures';
import { registerCalendarMenus, type CompanyData } from '../calendar/menus';
import '../calendar/page-messages';
import { Again, isoToday, pause, redraw, trouble, type Table } from '../calendar/parts';
import { addDays, dateText, dayText } from '../calendar/week';
import type { Card } from './today';

/** What was reported stays this many days. */
const BACK = 7;
const MOST = 80;

/** Reports of the last days, then those to come, of all companies in the lists */
export function reportsAround(r: CompaniesReply, today: string): { past: Past[]; next: Coming[] } {
  return { past: pastOf(r.companies, 'reports', today, addDays(today, -BACK)).reverse(), next: comingOf(r.companies, today).slice(0, MOST) };
}

/** When the companies of the watchlists report, beside the chart */
export function createReports(): Card {
  const el = h('div', { class: 'wd-today wd-reports' });
  let last: CompaniesReply | null = null;
  let failed = '';
  let asking: AbortController | null = null;
  let lines: string[][] = [];

  const nameOf = (symbol: string): string => last?.names?.[symbol]?.name ?? '';
  const say = (text: string): HTMLElement => h('p', { class: 'wd-note' }, text);
  const row = (symbol: string, id: string, figure: string, tone: string, data: Pick<CompanyData, 'next' | 'text'>, guessed = false): HTMLElement => {
    const code = shortSymbol(symbol);
    const logo = symbolLogo();
    logo.set(symbol, code, nameOf(symbol));
    const r = h(
      'button',
      { type: 'button', class: `wd-event wd-report${symbol === charts.active()?.symbol ? ' current' : ''}${tone ? ' past' : ''}`, tip: nameOf(symbol), data: { id, symbol }, on: { click: () => commands.run('watchlist.open', { symbol }) } },
      logo.el,
      h('b', null, code),
      h('span', { class: 'wd-what' }, nameOf(symbol)),
      guessed && h('em', { class: 'cal-guess', tip: t('cal.guessed.tip') }, t('cal.guessed')),
      h('span', { class: `wd-figure ${tone}` }, figure),
    );
    menuTarget(r, () => ({ target: 'calendar.company', title: [code, nameOf(symbol)].filter(Boolean).join(' · '), data: { ...data, symbol, beside: true, price: last?.names?.[symbol]?.price } satisfies CompanyData }));
    return r;
  };

  const draw = (): void => {
    lines = [];
    if (!last) return redraw(el, [say(failed || t('world.wait'))]);
    const today = isoToday();
    const { past, next } = reportsAround(last, today);
    const wrong = failed || trouble(last, last.companies.length === 0);
    const out: HTMLElement[] = wrong ? [say(wrong)] : [];
    let day = '';
    const head = (on: string): void => {
      if (on !== day) out.push(h('h3', { class: 'wd-day', data: { day: on } }, dayText(on, Number(today.slice(0, 4)))));
      day = on;
    };
    for (const e of past) {
      head(e.date);
      const got = e.eps === undefined ? '' : `${t('cal.col.eps')} ${perShare(e.eps)}`;
      const beat = e.surprise === undefined ? '' : `${e.surprise > 0 ? '+' : ''}${e.surprise.toFixed(1)}%`;
      const text = [e.date, e.period, got, beat].filter(Boolean).join(' · ');
      lines.push([e.date, shortSymbol(e.symbol), nameOf(e.symbol), e.eps === undefined ? '' : perShare(e.eps), e.forecast === undefined ? '' : perShare(e.forecast)]);
      out.push(row(e.symbol, `${e.symbol} ${e.date}`, [got, beat].filter(Boolean).join(' '), e.surprise ? (e.surprise > 0 ? 'up' : 'down') : 'flat', { text }));
    }
    for (const c of next) {
      head(c.date);
      const text = `${shortSymbol(c.symbol)} · ${c.date}${c.guessed ? ` (${t('cal.guessed')})` : ''}`;
      lines.push([c.date, shortSymbol(c.symbol), nameOf(c.symbol), '', c.forecast === undefined ? '' : perShare(c.forecast)]);
      out.push(row(c.symbol, `next ${c.symbol}`, c.forecast === undefined ? '' : `${t('cal.col.epsForecast')} ${perShare(c.forecast)}`, '', { text, next: c.date > today ? { date: c.date, what: 'report' } : undefined }, c.guessed));
    }
    if (last.left) out.push(say(t('cal.companies.left', { done: last.total - last.left, n: last.total })));
    else if (day === '' && !wrong) out.push(say(t(last.total === 0 ? 'cal.companies.none' : 'cal.coming.none')));
    redraw(el, out);
  };
  const load = (): void => {
    asking?.abort();
    const own = (asking = new AbortController());
    getCompanies('', own.signal).then(
      (r) => {
        if (own.signal.aborted) return;
        failed = '';
        last = r;
        draw();
        again.in(r.left && r.state === 'ok' ? 4_000 : pause(r));
      },
      (err: Error) => {
        if (own.signal.aborted || isAbort(err)) return;
        failed = t('world.failed', { error: err.message });
        draw();
        again.in(60_000);
      },
    );
  };
  const again = new Again(load);
  const table = (): Table => ({ name: `earnings-${isoToday()}`, head: ['date', 'symbol', 'company', 'eps', 'epsForecast'].map((c) => t(`cal.col.${c}`)), rows: lines });
  const off = [
    registerCalendarMenus(() => ({ tools: [], el, refresh: load, table, destroy: () => undefined })),
    store.subscribe((s) => s.watchlists, () => again.in(1500)),
    workspace.events.on('active', (c) => el.querySelectorAll<HTMLElement>('.wd-report').forEach((r) => r.classList.toggle('current', r.dataset.symbol === c?.symbol))),
  ];
  menuTarget(el, () => ({ target: 'calendar.list', title: t('world.reports') }));
  draw();
  load();
  return {
    el,
    refresh: load,
    destroy: () => {
      off.forEach((f) => f());
      again.destroy();
      asking?.abort();
    },
  };
}
