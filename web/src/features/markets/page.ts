import { t } from '../../core/i18n';
import { isOverlayOpen } from '../../ui/overlay';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { createTabs, type Tabs } from '../../ui/tabs';
import './markets.css';
import './movers.css';
import { registerPageMenus } from './menus';
import './page-messages';
import { createScreener } from './screener';
import { market, MARKET_IDS, type MarketId } from './market';
import './movers-messages';
import { TABS, type TabId } from './tabs';
import { Status } from './status';
import { commands } from '../../core/commands';

/** What a tab of the page is made of */
export interface View {
  el: HTMLElement;
  destroy(): void;
  refresh(): void;
}

const ICONS: Record<TabId, string> = { screener: 'filter', heatmap: 'treemap', movers: 'sort', pine: 'indicators', list: 'table', calendar: 'calendar', yields: 'percent' };

/** All but the screener are loaded when they are opened. */
const VIEWS: Record<Exclude<TabId, 'screener'>, () => Promise<(status: Status) => View>> = {
  heatmap: () => import('./heatmap').then((m) => m.createHeatmap),
  movers: () => import('./movers').then((m) => m.createMovers),
  list: () => import('../watchtable/view').then((m) => m.createWatchTable),
  pine: () => import('./scan').then((m) => m.createScan),
  calendar: () => import('../calendar/view').then((m) => m.createCalendar),
  yields: () => import('../yields/view').then((m) => m.createYields),
};

/** Covers the charts and the drawing tools; the panels at the right stay, and follow the stock that is chosen. */
export class MarketsPage {
  private readonly el: HTMLElement;
  private readonly body = h('div', { class: 'mk-page-body' });
  private readonly tabs: Tabs;
  private readonly markets = MARKET_IDS.map((id) => h('button', { type: 'button', class: 'mk-market', data: { market: id }, on: { click: () => commands.run('markets.view', { market: id }) } }, t(`mkt.market.${id}`)));
  private readonly choice = h('div', { class: 'mk-markets', role: 'group', 'aria-label': t('mkt.title') }, this.markets);
  private readonly status = new Status();
  private readonly again: HTMLElement;
  private view: View | null = null;
  private tab: TabId | null = null;
  /** Counts what was asked for: code on its way for an earlier one is not shown. */
  private shown = 0;
  private readonly off: Array<() => void>;
  private readonly before = document.activeElement as HTMLElement | null;

  constructor(host: HTMLElement, close: () => void) {
    this.tabs = createTabs({
      items: TABS.map((id) => ({ id, title: `mkt.tab.${id}`, icon: ICONS[id] })),
      active: 'screener',
      onSelect: (tab) => commands.run('markets.view', { tab }),
    });
    this.again = h('button', { type: 'button', class: 'icon-btn sm', tip: t('mkt.refresh'), on: { click: () => this.view?.refresh() } }, icon('refresh'));
    menuTarget(this.again, () => ({ target: 'markets.refresh', title: t('mkt.every') }));
    this.el = h(
      'section',
      { class: 'mk-page', 'aria-label': t('mkt.title') },
      h(
        'div',
        { class: 'mk-top' },
        this.choice,
        this.tabs.el,
        h('span', { class: 'spacer' }),
        this.status.el,
        this.again,
        h('button', { type: 'button', class: 'icon-btn sm mk-close', tip: t('mkt.back'), tipKeys: 'Escape', on: { click: close } }, icon('x')),
      ),
      this.status.notice,
      this.body,
    );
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

  show(tab: TabId, of: MarketId = market.id): void {
    this.tabs.select(tab);
    this.tabs.el.querySelector(`[data-tab="${tab}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (this.tab === tab && market.id === of) return;
    this.tab = tab;
    this.view?.destroy();
    this.view = null;
    this.body.replaceChildren();
    this.status.clear();
    market.set(of);
    // A watchlist's table has what the list has, of whatever market, the Pine screener its own choice of stocks; calendars and yields are of none.
    this.choice.hidden = tab === 'list' || tab === 'pine' || tab === 'calendar' || tab === 'yields';
    this.markets.forEach((b) => {
      b.classList.toggle('active', b.dataset.market === of);
      b.setAttribute('aria-pressed', String(b.dataset.market === of));
    });
    // It has a button of its own to work everything out again.
    this.again.hidden = tab === 'pine';
    if (tab === 'screener') return this.mount(createScreener(this.status));
    const shown = ++this.shown;
    const make = VIEWS[tab]();
    void make.then((create) => {
      if (this.shown === shown && this.tab === tab && !this.view && this.el.isConnected) this.mount(create(this.status));
    });
  }

  private mount(v: View): void {
    this.view = v;
    this.body.replaceChildren(v.el);
    v.el.querySelector<HTMLElement>('.mk-grid, .wt-scroll')?.focus({ preventScroll: true });
  }

  destroy(): void {
    this.tab = null;
    this.view?.destroy();
    this.status.destroy();
    this.off.forEach((f) => f());
    this.el.remove();
    if (this.before?.isConnected) this.before.focus({ preventScroll: true });
  }
}
