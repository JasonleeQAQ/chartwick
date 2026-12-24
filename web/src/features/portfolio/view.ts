import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { quotes } from '../../net/market';
import { button, openDialog } from '../../ui/dialog';
import { menuTarget } from '../../ui/contextmenu';
import { h, setTip } from '../../ui/dom';
import { icon } from '../../ui/icons';
import type { View } from '../markets/page';
import type { Status } from '../markets/status';
import { money, tone } from '../strategy/format';
import { segments } from '../strategy/parts';
import { useActions } from './actions';
import { createBreakdown } from './breakdown';
import { desk, setDesk, setShown, type Shown } from './current';
import { Desk, getLook, TABS, type Tab } from './desk';
import { createHoldings } from './holdings';
import { rowsOf, type Row, type Totals } from './live';
import { localToday } from './model';
import { linesOf, summaryOf } from './notes';
import { createPerformance } from './performance';
import '../graphs/graphs.css';
import '../strategy/strategy.css';
import './portfolio.css';
import { portfolios } from './store';
import { fill } from './fill';
import { part } from './text';
import { createTransactions } from './transactions';
import type { Portfolio, Report } from './types';
import { createUpcoming } from './upcoming';

/** All that a tab draws */
export interface Scene {
  id: string;
  data: Portfolio;
  /** null while the server is at work */
  report: Report | null;
  rows: Row[];
  totals: Totals | null;
}
export interface TabView {
  el: HTMLElement;
  draw(s: Scene): void;
  shown: Shown;
  destroy(): void;
}
const TAB_VIEWS: Record<Tab, () => TabView> = { holdings: createHoldings, performance: createPerformance, breakdown: createBreakdown, upcoming: createUpcoming, transactions: createTransactions };

/** The owner's portfolios: what is held, what it has earned, and every transaction. */
export function createPortfolio(status: Status): View {
  const offActions = useActions();
  const d = new Desk();
  setDesk(d);
  let tab: { id: Tab; view: TabView } | null = null;
  let watched = '';
  let unwatch = (): void => undefined;
  let frame = 0;
  let loaded = false;
  let trouble = '';
  let scene: Scene | null = null;
  /** While a button is down nothing is drawn anew: what is pressed would be gone before the click. */
  let down = false;
  let late = false;

  const chips = h('div', { class: 'gr-chips pf-chips', role: 'group', 'aria-label': t('mkt.portfolio') });
  const figures = h('div', { class: 'pf-figures', role: 'group', 'aria-label': t('pf.figures') });
  // Below everything: it comes when answers come, and must not push what is about to be clicked.
  const notices = h('div', { class: 'pf-notices', role: 'status' });
  const tabs = h('div', { class: 'pf-tabs' });
  const body = h('div', { class: 'pf-body' });
  const empty = h('div', { class: 'pf-empty', hidden: true });
  const el = h('div', { class: 'mk-view pf' }, h('div', { class: 'pf-top' }, chips, figures), tabs, body, empty, notices);
  // Without a portfolio the menu of the page is there, which names the ways to one.
  menuTarget(el, () => (d.id ? { target: 'portfolio.item', title: d.data?.name, data: { portfolio: d.id } } : null));

  const act = (name: string, label: string, ic: string, run: () => void, cls = ''): HTMLElement => h('button', { type: 'button', class: `mk-pill ${cls}`, data: { act: name }, on: { click: run } }, icon(ic), h('span', { class: 'mk-pill-text' }, label));

  const drawChips = (): void => {
    const list = portfolios.list();
    const anew = fill(chips, JSON.stringify([d.id, list.map((x) => [x.id, x.data.name])]), () => [
      ...list.map(({ id, data }) => {
        const on = id === d.id;
        const b = h('button', { type: 'button', class: `mk-pill${on ? ' on' : ''}`, 'aria-pressed': String(on), data: { portfolio: id }, on: { click: () => commands.run('portfolio.open', { portfolio: id }) } }, h('span', { class: 'mk-pill-text' }, data.name));
        menuTarget(b, () => ({ target: 'portfolio.item', title: data.name, data: { portfolio: id } }));
        return b;
      }),
      act('new', t('pf.new'), 'plus', () => commands.run('portfolio.new')),
      act('import', t('pf.import'), 'upload', () => commands.run('portfolio.import')),
    ]);
    if (anew) chips.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const figure = (id: string, value: string, more = '', cls = '', tip = ''): HTMLElement => {
    const x = h('div', { class: 'pf-figure', data: { figure: id } }, h('span', { class: 'pf-figure-name' }, t(`pf.head.${id}`)), h('b', { class: cls }, value), h('small', { class: cls }, more));
    if (tip) setTip(x, tip);
    return x;
  };
  const drawFigures = (s: Scene): void => {
    const { totals: x, report: r } = s;
    const cur = s.data.currency;
    figures.classList.toggle('old', !d.fresh);
    if (!x || !r) return void figures.replaceChildren(h('span', { class: 'muted' }, t(d.error ? 'pf.noReport' : 'pf.reading')));
    figures.replaceChildren(
      figure('value', money(x.value), cur, '', x.without > 0 ? t('pf.head.without', { n: x.without }) : ''),
      figure('day', money(x.day, true), part(x.dayPart), tone(x.day), t('pf.head.day.tip')),
      figure('open', money(x.open, true), part(x.cost > 0 ? x.open / x.cost : null), tone(x.open), t('pf.head.open.tip')),
      figure('realised', money(x.realised, true), '', tone(x.realised), t('pf.head.realised.tip')),
      figure('income', money(x.income, true), '', tone(x.income), t('pf.head.income.tip')),
      figure('gain', money(x.gain, true), part(r.spans.find((y) => y.id === 'All')?.return), tone(x.gain), t('pf.head.gain.tip')),
      ...(r.cash ? [figure('free', money(x.free), x.free < 0 ? t('pf.head.free.debt') : '', x.free < 0 ? 'down' : '', t(x.free < 0 ? 'pf.head.free.debt.tip' : 'pf.head.free.tip'))] : []),
      ...(x.aside > 0 ? [figure('aside', money(x.aside), '', '', t('pf.head.aside.tip'))] : []),
    );
  };

  const drawNotices = (s: Scene): void => {
    const r = s.report;
    const list: HTMLElement[] = [];
    const line = (id: string, text: string, label?: string, run?: () => void, warn = true): void => void list.push(h('div', { class: `pf-notice${warn ? ' warn' : ''}`, data: { notice: id } }, icon(warn ? 'warning' : 'info'), h('span', null, text), label && run ? button(label, run) : null));
    if (portfolios.offline) line('offline', t('pf.waits'));
    if (d.error && !d.busy) line('error', t('pf.report.failed', { error: d.error }), t('pf.again'), () => d.ask());
    if (r) {
      const look = (): void => void commands.run('portfolio.offers');
      const split = [...new Set(r.offers.filter((o) => o.kind === 'split').map((o) => shortSymbol(o.symbol)))];
      // Without it the figures are not a little wrong but by the whole ratio.
      if (split.length > 0) line('offers', t('pf.offers.split', { names: split.join(', '), n: r.offers.length }), t('pf.offers.look'), look);
      else if (r.offers.length > 0) line('offers', t('pf.offers.some', { n: r.offers.length }), t('pf.offers.look'), look, false);
      const sum = summaryOf(r);
      if (sum) line('lacks', sum, t('pf.notes.look'), openNotes);
    }
    fill(notices, list.map((x) => x.textContent).join('\n'), () => list);
  };
  const openNotes = (): void => {
    const s = scene;
    if (!s?.report) return;
    const dlg = openDialog({ title: t('pf.notes.title'), className: 'pf-dialog wide', body: h('div', { class: 'dialog-body pf-lacks', data: { nativeMenu: '' } }, linesOf(s.report, s.data).map((g) => h('section', null, h('h3', null, g.title), h('ul', null, g.lines.map((x) => h('li', null, x)))))), footer: [h('span', { class: 'spacer' }), button(t('common.close'), () => dlg.close())] });
  };

  const drawEmpty = (): void => {
    const none = portfolios.list().length === 0;
    empty.hidden = !none;
    figures.hidden = tabs.hidden = body.hidden = none;
    if (!none) return;
    if (!loaded) return void fill(empty, `wait ${trouble}`, () => [h('p', null, trouble ? t('pf.load.failed', { error: trouble }) : t('pf.loading')), trouble ? button(t('pf.again'), start, 'primary') : null]);
    fill(empty, 'none', () => [
      h('h2', null, t('pf.empty.title')),
      h('p', null, t('pf.empty.what')),
      h('div', { class: 'pf-empty-do' }, button(t('pf.empty.new'), () => commands.run('portfolio.new'), 'primary'), button(t('pf.empty.import'), () => commands.run('portfolio.import')), button(t('pf.empty.paper'), () => commands.run('portfolio.fromPaper')), button(t('pf.deleted'), () => commands.run('portfolio.deleted'))),
    ]);
  };

  /** Prices of now, of what is held or was traded */
  const watch = (r: Report | null): void => {
    const symbols = r ? r.holdings.map((x) => x.symbol) : [];
    const key = symbols.join(' ');
    if (key === watched) return;
    watched = key;
    unwatch();
    unwatch = symbols.length > 0 ? quotes.subscribe(symbols, soon) : () => undefined;
  };

  const draw = (): void => {
    frame = 0;
    if (down) return void (late = true);
    drawChips();
    drawEmpty();
    const { data, report } = d;
    if (!data) {
      notices.replaceChildren();
      status.plain('');
      return watch(null);
    }
    watch(report);
    const live = report && rowsOf(report, data, (s) => quotes.get(s), localToday());
    const s: Scene = (scene = { id: d.id, data, report, rows: live?.rows ?? [], totals: live?.totals ?? null });
    drawFigures(s);
    drawNotices(s);
    const look = getLook();
    fill(tabs, look.tab, () => [
      segments({ label: t('pf.view'), items: TABS.map((id) => ({ id, title: t(`pf.tab.${id}`) })), value: look.tab, onPick: (id) => commands.run('portfolio.tab', id) }),
      act('add', t('pf.tx.add'), 'plus', () => commands.run('portfolio.tx.add'), 'primary'),
    ]);
    if (tab?.id !== look.tab) {
      tab?.view.destroy();
      tab = { id: look.tab, view: TAB_VIEWS[look.tab]() };
      body.replaceChildren(tab.view.el);
      setShown(tab.view.shown);
    }
    tab.view.draw(s);
    el.dataset.state = d.fresh && report?.pending.length === 0 ? 'ready' : 'busy';
    const names = report?.sources.join(', ') ?? '';
    status.plain([portfolios.waiting() ? t('pf.saving') : d.busy && !d.fresh ? t('pf.working') : '', report && report.pending.length > 0 ? t('pf.pending', { n: report.pending.length }) : '', names && t('pf.source', { names })].filter(Boolean).join(' · ') || t(report ? 'pf.txs.none' : 'pf.reading'));
  };
  /** Prices come one after the other; one picture for all of them is enough. */
  function soon(): void {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function start(): void {
    trouble = '';
    portfolios.refresh().then(
      () => {
        loaded = true;
        if (desk() !== d) return;
        d.ask();
        soon();
      },
      (err: unknown) => {
        trouble = (err as Error).message;
        soon();
      },
    );
  }

  const press = (): void => void (down = true);
  const release = (): void => {
    down = false;
    // The click comes right after this.
    if (late) window.setTimeout(soon);
    late = false;
  };
  el.addEventListener('pointerdown', press);
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);

  const off = [d.events.on('changed', soon), charts.host?.undo.events.on('changed', soon)];
  draw();
  start();

  return {
    el,
    refresh: start,
    destroy: () => {
      cancelAnimationFrame(frame);
      off.forEach((f) => f?.());
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      unwatch();
      tab?.view.destroy();
      d.destroy();
      setDesk(null);
      setShown(null);
      offActions();
    },
  };
}
