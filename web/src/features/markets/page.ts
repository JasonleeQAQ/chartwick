import { t } from '../../core/i18n';
import { isOverlayOpen } from '../../ui/overlay';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { openMenu } from '../../ui/menu';
import { createTabs, type Tabs } from '../../ui/tabs';
import './markets.css';
import './movers.css';
import './tiles.css';
import { registerPageMenus, type PageData } from './menus';
import { Kept, returnTo } from './place';
import './page-messages';
import { createScreener } from './screener';
import { market, marketIds, type MarketId } from './market';
import './movers-messages';
import './pairs-messages';
import './abroad-messages';
import { isTableOnly, NAMED, nameFor, TAB_ICONS, type TabId } from './tabs';
import { Status, waiting } from './status';
import { commands } from '../../core/commands';

/** What a tab of the page is made of */
export interface View {
  el: HTMLElement;
  destroy(): void;
  refresh(): void;
  /** Beside the chart, not on the page: what can be done to its bar has it opened first. */
  side?: { showBar(): void };
  /** What its list is of, where that is not told by the name of the page: another list begins at its top. */
  place?(): string;
}

/** The lists that one comes back to where one was; the calendar and the long tables see to it themselves. */
const LISTS = '.mv-scroll, .wd-scroll, .wt-scroll, .nw-scroll, .gr-scroll, .yld-scroll, .ec-scroll, .opt-scroll';
const places = new Kept<number>();

/** All but the screener are loaded when they are opened. */
const VIEWS: Record<Exclude<TabId, 'screener'>, () => Promise<(status: Status) => View>> = {
  start: () => import('../world/start').then((m) => m.createStart),
  world: () => import('../world/view').then((m) => m.createWorld),
  heatmap: () => import('./heatmap').then((m) => m.createHeatmap),
  movers: () => import('./movers').then((m) => m.createMovers),
  list: () => import('../watchtable/view').then((m) => m.createWatchTable),
  pine: () => import('./scan').then((m) => m.createScan),
  news: () => import('../news/view').then((m) => m.createNewsPage),
  calendar: () => import('../calendar/view').then((m) => m.createCalendar),
  yields: () => import('../yields/view').then((m) => m.createYields),
  options: () => import('../options/view').then((m) => m.createOptions),
  graphs: () => import('../graphs/view').then((m) => m.createGraphs),
  portfolio: () => import('../portfolio/view').then((m) => m.createPortfolio),
  economy: () => import('../economy/view').then((m) => m.createEconomy),
};

/** Covers the charts and the drawing tools; the panels at the right stay, and follow the stock that is chosen. */
export class MarketsPage {
  private readonly el: HTMLElement;
  private readonly body = h('div', { class: 'mk-page-body' });
  private readonly tabs: Tabs;
  private readonly markets = marketIds().map((id) => h('button', { type: 'button', class: 'mk-market', data: { market: id }, on: { click: () => commands.run('markets.view', { market: id }) } }, t(`mkt.market.${id}`)));
  private readonly choice = h('div', { class: 'mk-markets', role: 'group', 'aria-label': t('mkt.title') }, this.markets);
  private readonly status = new Status();
  private readonly again: HTMLElement;
  /** All pages by name, when the bar has no room for them. */
  private readonly pages: HTMLElement;
  private view: View | null = null;
  private tab: TabId | null = null;
  private wanted: TabId = 'start';
  private giveUp = (): boolean => false;
  /** Counts what was asked for: code on its way for an earlier one is not shown. */
  private shown = 0;
  private readonly off: Array<() => void>;
  private readonly before = document.activeElement as HTMLElement | null;

  constructor(host: HTMLElement, close: () => void) {
    this.pages = h('button', { type: 'button', class: 'icon-btn sm mk-pages', hidden: true, 'aria-haspopup': 'menu', tip: t('mkt.pages'), on: { click: () => this.openPages() } }, icon('chevron-down'));
    this.tabs = createTabs({
      items: NAMED.map((id) => ({ id, title: `mkt.tab.${id}`, icon: TAB_ICONS[id] })),
      active: 'screener',
      onSelect: (tab) => commands.run('markets.view', { tab }),
      onCut: (cut) => (this.pages.hidden = !cut),
    });
    this.again = h('button', { type: 'button', class: 'icon-btn sm', tip: t('mkt.refresh'), on: { click: () => this.reload() } }, icon('refresh'));
    menuTarget(this.again, () => ({ target: 'markets.refresh', title: t('mkt.every') }));
    this.el = h(
      'section',
      { class: 'mk-page', 'aria-label': t('mkt.title') },
      h(
        'div',
        { class: 'mk-top' },
        this.choice,
        this.tabs.el,
        this.pages,
        h('span', { class: 'spacer' }),
        this.status.el,
        this.again,
        h('button', { type: 'button', class: 'icon-btn sm mk-close', tip: t('mkt.back'), tipKeys: 'Escape', on: { click: close } }, icon('x')),
      ),
      this.status.notice,
      this.body,
    );
    // What lies in the page and has a menu of its own answers first.
    menuTarget(this.el, (p) => {
      const over = p.el.closest<HTMLElement>('.mk-top [data-tab]')?.dataset.tab as TabId | undefined;
      const tab = over ?? (this.tab && nameFor(this.tab));
      return tab ? { target: 'markets.page', title: t(`mkt.tab.${tab}`), data: { tab, here: this.tab ? nameFor(this.tab) : null } satisfies PageData } : null;
    });
    const esc = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape' || ev.defaultPrevented || ev.isComposing || isOverlayOpen()) return;
      ev.preventDefault();
      ev.stopPropagation();
      close();
    };
    window.addEventListener('keydown', esc);
    this.off = [() => window.removeEventListener('keydown', esc), registerPageMenus(() => this.view)];
    host.append(this.el);
  }

  show(tab: TabId, wanted: MarketId = market.id): void {
    const several = tab === 'start' || tab === 'heatmap' || tab === 'movers';
    const of = several && isTableOnly(wanted) ? 'coins' : wanted;
    this.tabs.select(nameFor(tab));
    this.tabs.el.querySelector(`[data-tab="${nameFor(tab)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (this.tab === tab && market.id === of) return;
    this.leave();
    this.wanted = this.tab = tab;
    this.el.dataset.page = tab;
    this.body.replaceChildren();
    this.status.clear();
    market.set(of);
    // A watchlist's table has what the list has, of whatever market, the Pine screener its own choice of stocks; the other pages are of none.
    this.choice.hidden = tab === 'list' || tab === 'world' || tab === 'pine' || tab === 'news' || tab === 'calendar' || tab === 'yields' || tab === 'options' || tab === 'graphs' || tab === 'portfolio' || tab === 'economy';
    this.markets.forEach((b) => {
      b.hidden = several && isTableOnly(b.dataset.market as MarketId);
      b.classList.toggle('active', b.dataset.market === of);
      b.setAttribute('aria-pressed', String(b.dataset.market === of));
      if (b.dataset.market === of) requestAnimationFrame(() => b.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    });
    // It has a button of its own to work everything out again.
    this.again.hidden = tab === 'pine';
    if (tab === 'screener') return this.mount(createScreener(this.status));
    const shown = ++this.shown;
    const make = VIEWS[tab]();
    const fits = (): boolean => this.shown === shown && this.tab === tab && !this.view && this.el.isConnected;
    this.body.append(waiting());
    make.then(
      (create) => {
        if (fits()) this.mount(create(this.status));
      },
      (err: Error) => {
        if (!fits()) return;
        this.body.replaceChildren();
        this.status.failed(err);
        // Its name or the button beside it asks again.
        this.tab = null;
      },
    );
  }

  private reload(): void {
    if (this.view) this.view.refresh();
    else if (!this.tab) commands.run('markets.view', { tab: this.wanted });
  }

  private placeOf(): string {
    return `${this.tab} ${market.id} ${this.view?.place?.() ?? ''}`;
  }

  /** Remembers how far one was, and takes the view away. */
  private leave(): void {
    const list = this.view?.el.querySelector(LISTS);
    if (!this.giveUp() && list) places.set(this.placeOf(), list.scrollTop);
    this.view?.destroy();
    this.view = null;
  }

  private openPages(): void {
    const now = this.tab && nameFor(this.tab);
    openMenu(this.pages, NAMED.map((id) => ({ id: `page.${id}`, label: `mkt.tab.${id}`, icon: TAB_ICONS[id], checked: id === now, run: () => commands.run('markets.view', { tab: id }) })));
  }

  private mount(v: View): void {
    this.view = v;
    this.body.replaceChildren(v.el);
    v.el.querySelector<HTMLElement>('.mk-grid, .wt-scroll, .wd-scroll')?.focus({ preventScroll: true });
    this.giveUp = returnTo(v.el, LISTS, places.get(this.placeOf()) ?? 0);
  }

  destroy(): void {
    this.leave();
    this.tab = null;
    this.status.destroy();
    this.off.forEach((f) => f());
    this.el.remove();
    if (this.before?.isConnected) this.before.focus({ preventScroll: true });
  }
}
