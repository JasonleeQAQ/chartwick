import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { perFrame } from '../../core/scheduler';
import { store } from '../../core/store';
import { workspace } from '../../layout/workspace';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { facts } from '../../panels/watchlist/facts';
import { watchlists } from '../../panels/watchlist/service';
import '../../panels/details/company-messages';
import '../../panels/details/details.css';
import '../../panels/details/messages';
import '../../panels/watchlist/display-messages';
import type { View } from '../markets/page';
import type { Status } from '../markets/status';
import { feed } from './feed';
import { Grid } from './grid';
import { registerTableMenus } from './menus';
import './messages';
import { hasColumns, TABS, type TableTab } from './model';
import { createNews } from './news';
import { tableSettings } from './settings';
import { createShares } from './shares';
import { refusedText } from './text';
import './watchtable.css';

/** One of the tables, the news or the pictures */
export interface Part {
  el: HTMLElement;
  draw(): void;
  destroy(): void;
  /** The names and the rows as they are shown, for the clipboard and for a file */
  table?(): { head: string[]; rows: Array<Array<string | number | null>> };
}

/** The list that is open, as a page: a table for each kind of figures, its news and what it is made of. */
export function createWatchTable(status: Status): View & { part(): Part | null } {
  const off = new Disposer();
  const name: HTMLElement = h('button', { type: 'button', class: 'mk-pill wt-name', tip: t('watch.switch'), 'aria-haspopup': 'menu', on: { click: () => commands.run('watchlist.lists', { anchor: name }) } }, h('span', { class: 'mk-pill-text' }), icon('chevron-down'));
  const chips = new Map(
    TABS.map((id) => [id, h('button', { type: 'button', class: 'dt-chip', role: 'tab', data: { tab: id }, on: { click: () => commands.run('watchTable.tab', { tab: id }) } }, t(`wt.tab.${id}`))] as const),
  );
  const dollars = h('button', { type: 'button', class: 'mk-pill', tip: t('wt.dollars.tip'), data: { act: 'dollars' }, on: { click: () => commands.run('watchTable.dollars') } }, t('wt.dollars'));
  const save = h('button', { type: 'button', class: 'icon-btn sm', tip: t('mkt.export'), data: { act: 'export' }, on: { click: () => commands.run('watchTable.export') } }, icon('download'));
  const place = h('div', { class: 'wt-place' });
  const el = h('div', { class: 'mk-view wt' }, h('div', { class: 'mk-bar wt-bar' }, name, h('div', { class: 'wt-tabs', role: 'tablist' }, [...chips.values()]), h('span', { class: 'spacer' }), dollars, save), place);

  let part: Part | null = null;
  let shown: TableTab | null = null;
  const make = (tab: TableTab): Part => (tab === 'news' ? createNews() : tab === 'share' ? createShares() : new Grid(tab));
  const say = (): void => status.plain(feed.open > 0 ? t('wt.reading', { n: feed.open }) : [t('wt.symbols', { n: watchlists.symbols().length }), refusedText()].filter(Boolean).join(' · '));
  const draw = perFrame(() => {
    const s = tableSettings.get();
    setText(name.firstElementChild as HTMLElement, watchlists.active()?.name || t('watch.unnamed'));
    for (const [id, b] of chips) {
      b.classList.toggle('on', id === s.tab);
      b.setAttribute('aria-selected', String(id === s.tab));
    }
    dollars.classList.toggle('on', s.dollars);
    dollars.setAttribute('aria-pressed', String(s.dollars));
    dollars.hidden = !hasColumns(s.tab);
    save.hidden = !hasColumns(s.tab);
    if (s.tab !== shown) {
      part?.destroy();
      shown = s.tab;
      part = make(s.tab);
      place.replaceChildren(part.el);
      chips.get(s.tab)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (!isPhone()) part.el.querySelector<HTMLElement>('.wt-scroll')?.focus({ preventScroll: true });
    }
    part?.draw();
    say();
  });
  // What is read comes in one by one, so not every answer draws the page.
  let soon = 0;
  const later = (): void => {
    if (soon) return;
    soon = window.setTimeout(() => {
      soon = 0;
      draw();
    }, 200);
  };
  menuTarget(el, () => ({ target: 'watchTable.header', title: watchlists.active()?.name, data: { col: null } }));
  // Figures grow old; what is still good is not asked for again.
  const clock = window.setInterval(() => !document.hidden && draw(), 60_000);
  off.add(
    registerTableMenus(() => part),
    feed.events.on('changed', later),
    facts.events.on('changed', later),
    tableSettings.on(() => draw()),
    store.subscribe((s) => watchlists.active(s), draw),
    workspace.events.on('active', () => draw()),
    () => window.clearInterval(clock),
    () => window.clearTimeout(soon),
    () => draw.cancel(),
    () => part?.destroy(),
    () => feed.want([]),
  );
  draw();
  return {
    el,
    place: () => `${tableSettings.get().tab} ${watchlists.active()?.id ?? ''}`,
    part: () => part,
    refresh: () => {
      feed.forget();
      draw();
    },
    destroy: () => off.dispose(),
  };
}
