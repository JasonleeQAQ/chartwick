import { contextMenus, type ContextEntry, type MenuContext, type MenuProvider } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { TECHNICAL_GROUP_IDS, TECHNICAL_GROUPS } from '../../features/markets/technical';
import '../../features/markets/technical-messages';
import '../../layout/menu-messages';
import { workspace } from '../../layout/workspace';
import { quotes } from '../../net/market';
import { toMenuItems } from '../../ui/context-view';
import { commandItem, compactItems, openMenu, type MenuEntry, type MenuItem } from '../../ui/menu';
import { t } from '../../core/i18n';
import type { Watchlist } from '../../net/types';
import { commands } from '../../core/commands';
import { groups, isArranged, ordering } from './display';
import './display-messages';
import { titleOf } from './figures';
import { HOT, HOT_MARKETS, hotId } from './hot';
import './icons';
import { favorites, recent } from './lists';
import { isBare } from './model';
import { picked } from './picked';
import { GROUPS } from './arrange';
import { COLOUR, COLOURS, isFlagList, isHotList, watchlists } from './service';
import { FUNDAMENTALS, isFigure, PARTS, PRICES, viewSettings, type ColumnId } from './settings';

const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });
const nameOf = (w: Watchlist): string => w.name || 'watch.unnamed';
/** Its key works in the list only, so no command owns it; a finger has no use for it. */
const flagKey = (): string | undefined => (window.matchMedia('(hover: none)').matches ? undefined : 'Alt+Enter');

/** Lists a menu names; the dialog has them all. */
const MOST = 10;

const fixed = (id?: string): boolean => isHotList(watchlists.get(id)?.id);

/** Lists of what moves, by market */
const hotMenu = (): ContextEntry => ({
  label: 'watch.hot',
  icon: 'flame',
  submenu: HOT_MARKETS.map((m) => ({ label: `watch.hot.${m}`, icon: '', submenu: HOT[m].map((top) => cmd('watchlist.switch', { id: hotId(m, top) }, { label: `watch.hot.${top}` })) })),
});

const sortMenu = (section?: number): ContextEntry | false => !fixed() && ({
  label: 'watch.sort',
  icon: 'sort',
  submenu: [
    cmd('watchlist.sort', { key: 'symbol', section }, { label: 'watch.sort.symbol' }),
    cmd('watchlist.sort', { key: 'chg', desc: true, section }, { label: 'watch.sort.chgDown' }),
    cmd('watchlist.sort', { key: 'chg', section }, { label: 'watch.sort.chgUp' }),
    cmd('watchlist.sort', { key: 'last', desc: true, section }, { label: 'watch.sort.last' }),
  ],
});

/** All colours in one line; the one the symbols have is ticked. */
export const flagMenu = (symbols: string[]): ContextEntry => ({
  swatches: COLOURS.map((colour) => ({ command: 'watchlist.flag', arg: { symbols, colour }, label: `watch.flag.${colour}`, color: COLOUR[colour] })),
});
const columnItems = (ids: readonly ColumnId[]): ContextEntry[] => ids.map((column) => cmd('watchlist.column', { column }, { label: titleOf(column), keepOpen: true }));
/** With all of them in one list nobody finds anything. */
const columnsMenu = (): ContextEntry[] => [
  ...columnItems(PRICES),
  { label: 'watch.fig', icon: '', submenu: columnItems(FUNDAMENTALS) },
  ...TECHNICAL_GROUP_IDS.map((g) => ({ label: `mkt.group.${g}`, icon: '', submenu: columnItems((TECHNICAL_GROUPS[g] as readonly string[]).filter(isFigure)) })),
];

/** What of the list is shown and in which order; the list itself stays as it is. */
const viewItems = (): ContextEntry[] => [
  { label: 'watch.columns', icon: 'cols', submenu: columnsMenu() },
  { label: 'watch.order', icon: 'sort', submenu: (['symbol', ...viewSettings.get().cols] as const).map((key) => cmd('watchlist.order', { key }, { label: titleOf(key), hint: ordering.get()?.key === key ? (ordering.get()?.desc ? '↓' : '↑') : undefined })) },
  { label: 'watch.group', icon: 'list', submenu: GROUPS.map((group) => cmd('watchlist.group', { group }, { label: `watch.group.${group}` })) },
  { label: 'watch.parts', icon: 'eye', submenu: PARTS.map((part) => cmd('watchlist.part', { part }, { label: `watch.part.${part}`, keepOpen: true })) },
  cmd('watchlist.table', undefined, { toggle: true }),
];

/** All lists, those that have the symbols ticked, and a new one */
export const addToMenu = (symbols: string[], display?: string): ContextEntry => ({
  label: 'watch.addTo',
  icon: 'star',
  submenu: [
    ...watchlists.all().map((w) => cmd('watchlist.addTo', { id: w.id, symbols, display }, { label: nameOf(w) })),
    'separator',
    cmd('watchlist.new', { symbols }),
  ],
});

const sectionsMenu = (symbols: string[]): ContextEntry | false => {
  const w = watchlists.active();
  return (
    w !== undefined &&
    viewSettings.get().group === 'section' &&
    w.sections.length > 1 && {
      label: 'watch.move',
      icon: 'swap',
      submenu: w.sections.map((s, to) => cmd('watchlist.move', { symbols, to }, { label: s.name || (isBare(w, to) ? 'watch.section.none' : `${to + 1}`) })),
    }
  );
};

/** The charts of the layout by place, when there are several. */
const chartsMenu = (symbol: string): ContextEntry | false => {
  const places = workspace.places();
  return (
    places.length > 1 && {
      label: 'layout.openIn',
      icon: 'layout',
      submenu: places.map((p, to) => cmd('layout.openIn', { symbol, to }, { label: 'layout.place', vars: { n: to + 1, symbol: shortSymbol(p.symbol), tf: p.tf } })),
    }
  );
};

/** Not while the rows are shown in another order: nothing would be seen to move. */
const placeMenu = (symbols: string[]): ContextEntry | false =>
  !isArranged() &&
  !fixed() && {
    label: 'watch.position',
    icon: 'scale',
    submenu: ['up', 'down', 'top', 'bottom'].map((to) => cmd('watchlist.shift', { symbols, to }, { label: `watch.${to}` })),
  };

const rowMenu: MenuProvider = (x) => {
  const { symbol, section } = x.data as { symbol: string; section: number };
  const a = { symbol, section };
  const own = !isFlagList(watchlists.active()?.id) && !fixed();
  return [
    { id: 'flag', order: 5, items: [cmd('watchlist.flag', { symbol }, { hint: flagKey() }), flagMenu([symbol])] },
    { id: 'open', order: 10, items: [cmd('watchlist.open', a), chartsMenu(symbol), cmd('layout.openInNewCell', a), cmd('symbol.openTab', a), cmd('symbol.info', a), symbol.startsWith('US:') && cmd('details.enlarge', { symbol, block: 'financials' }, { label: 'watch.financials', icon: 'info' })] },
    { id: 'alert', order: 30, items: [cmd('alert.create', { symbol, price: quotes.get(symbol)?.last }), cmd('watchlist.compare', a)] },
    { id: 'place', order: 40, items: [sectionsMenu([symbol]), placeMenu([symbol]), addToMenu([symbol])] },
    { id: 'edit', order: 50, items: [own && cmd('watchlist.label', a), cmd('symbol.copy', { symbol }), cmd('watchlist.select', a)] },
    { id: 'list', order: 60, items: [!fixed() && cmd('watchlist.addSymbol', { after: symbol, section }), own && cmd('watchlist.section.here', a), sortMenu()] },
    { id: 'remove', order: 90, items: [!fixed() && cmd('watchlist.remove', a, { danger: true })] },
  ];
};

/** A symbol in the search: where to open it, and what can be done without opening it. */
const hitMenu: MenuProvider = (x) => {
  const { symbol, display } = x.data as { symbol: string; display?: string };
  const a = { symbol };
  return [
    { id: 'open', order: 10, items: [cmd('watchlist.open', a), chartsMenu(symbol), cmd('layout.openInNewCell', a), cmd('symbol.openTab', a), cmd('symbol.info', a)] },
    { id: 'alert', order: 30, items: [cmd('alert.create', { symbol, price: quotes.get(symbol)?.last }), cmd('watchlist.compare', a)] },
    { id: 'place', order: 40, items: [addToMenu([symbol], display), flagMenu([symbol])] },
    { id: 'edit', order: 50, items: [cmd('symbol.copy', a)] },
  ];
};

const rowsMenu: MenuProvider = (x) => {
  const symbols = x.ids ?? picked.list();
  const vars = { n: symbols.length };
  return [
    { id: 'flag', order: 5, items: [cmd('watchlist.flag', { symbols }, { hint: flagKey() }), flagMenu(symbols)] },
    { id: 'alert', order: 30, items: [cmd('watchlist.compare', { symbols })] },
    { id: 'place', order: 40, items: [sectionsMenu(symbols), placeMenu(symbols), addToMenu(symbols)] },
    { id: 'select', order: 60, items: [cmd('watchlist.selectAll'), cmd('watchlist.selectNone')] },
    { id: 'remove', order: 90, items: [!fixed() && cmd('watchlist.remove', { symbols }, { danger: true, label: 'watch.remove.many', vars })] },
  ];
};

const sectionMenu: MenuProvider = (x) => {
  const { section } = x.data as { section: number };
  const a = { section };
  const shut = Boolean(watchlists.active()?.sections[section]?.collapsed);
  const symbols = watchlists.active()?.sections[section]?.symbols.map((s) => s.symbol) ?? [];
  return [
    {
      id: 'open',
      order: 10,
      items: [
        cmd('watchlist.section.toggle', a, { label: shut ? 'watch.section.expand' : 'watch.section.collapse' }),
        cmd('watchlist.section.closeAll'),
        cmd('watchlist.section.openAll'),
        cmd('watchlist.addSymbol', a, { label: 'watch.section.addSymbol' }),
      ],
    },
    {
      id: 'place',
      order: 40,
      items: [
        cmd('watchlist.section.move', { ...a, to: -1 }, { icon: 'arrow-up' }),
        cmd('watchlist.section.move', { ...a, to: 1 }, { icon: 'arrow-down', label: 'watch.section.down' }),
        symbols.length > 0 && flagMenu(symbols),
        symbols.length > 0 && addToMenu(symbols),
        cmd('watchlist.section.select', a),
        sortMenu(section),
      ],
    },
    { id: 'edit', order: 50, items: [cmd('watchlist.section.rename', a), cmd('watchlist.section.add', a)] },
    { id: 'remove', order: 90, items: [cmd('watchlist.section.delete', a, { danger: true })] },
  ];
};

/** There is no such part in the list itself, so nothing to rename, move or delete. */
const groupMenu: MenuProvider = (x) => {
  const { group } = x.data as { group: string };
  const a = { section: -1, group };
  const symbols = groups.all().get(group) ?? [];
  return [
    { id: 'open', order: 10, items: [cmd('watchlist.section.toggle', a, { label: groups.isShut(group) ? 'watch.section.expand' : 'watch.section.collapse' }), cmd('watchlist.section.closeAll'), cmd('watchlist.section.openAll')] },
    { id: 'place', order: 40, items: symbols.length > 0 ? [flagMenu(symbols), addToMenu(symbols), cmd('watchlist.section.select', a)] : [] },
    { id: 'view', order: 50, items: viewItems() },
  ];
};

/** What can be done with one list, by its id. */
export const listItems = (id?: string): Array<ContextEntry | false> => [
  cmd('watchlist.favorite', { id }),
  !isFlagList(watchlists.get(id)?.id) && !fixed(id) && cmd('watchlist.rename', { id }),
  cmd('watchlist.copy', { id }),
  cmd('watchlist.export', { id }),
  !fixed(id) && cmd('watchlist.clear', { id }),
  !isFlagList(watchlists.get(id)?.id) && !fixed(id) && cmd('watchlist.delete', { id }, { danger: true }),
];

const headerMenu: MenuProvider = () => [
  { id: 'add', order: 10, items: fixed() ? [] : [cmd('watchlist.add'), cmd('watchlist.addSymbol'), !isFlagList(watchlists.active()?.id) && cmd('watchlist.section.add')] },
  { id: 'view', order: 50, items: [...viewItems(), ordering.get() && cmd('watchlist.order.reset'), Object.keys(viewSettings.get().widths).length > 0 && cmd('watchlist.widths')] },
  { id: 'list', order: 60, items: [sortMenu(), cmd('watchlist.section.closeAll'), cmd('watchlist.section.openAll'), cmd('watchlist.selectAll')] },
  { id: 'edit', order: 70, items: listItems() },
  { id: 'lists', order: 80, items: [cmd('watchlist.openDialog'), cmd('watchlist.new'), cmd('watchlist.import'), hotMenu(), watchlists.flagged().length > 0 && cmd('watchlist.unflagAll')] },
];

const itemMenu: MenuProvider = (x: MenuContext) => {
  const id = x.ids?.[0];
  return [
    { id: 'open', order: 10, items: [cmd('watchlist.switch', { id }, { label: 'watch.openList', icon: 'folder' })] },
    { id: 'edit', order: 70, items: listItems(id) },
  ];
};

/** Below the name of the list: other lists with one click, a star for favourites, and what can be done with this one. */
export function openListMenu(anchor: HTMLElement): void {
  const entry = (w: Watchlist): MenuEntry | null => {
    const starred = favorites.has(w.id);
    return commandItem('watchlist.switch', {
      arg: { id: w.id },
      label: nameOf(w),
      actions: [{ icon: starred ? 'star-full' : 'star', title: starred ? 'watch.favorite.off' : 'watch.favorite', run: () => commands.run('watchlist.favorite', { id: w.id }) }],
    });
  };
  const stars = favorites.list();
  const others = recent.list().filter((w) => !favorites.has(w.id) && !isFlagList(w.id) && !isHotList(w.id));
  // Lists nobody has opened yet on this server come last, as long as there is room.
  const flagged = watchlists.flagged().filter((w) => !favorites.has(w.id));
  const rest = watchlists.all().filter((w) => !stars.includes(w) && !others.includes(w));
  const lists = [...others, ...rest].slice(0, Math.max(3, MOST - stars.length));
  const about: MenuContext = { target: 'watchlist.header', title: watchlists.active()?.name, x: 0, y: 0, origin: 'mouse' };
  const items: Array<MenuItem | null | false> = [
    stars.length > 0 && { header: 'watch.favorites' },
    ...stars.map(entry),
    lists.length > 0 && { header: 'watch.recent' },
    ...lists.map(entry),
    flagged.length > 0 && { header: 'watch.flags' },
    ...flagged.map(entry),
    'separator',
    ...toMenuItems(contextMenus.build(about)),
  ];
  openMenu(anchor, compactItems(items), { sheet: true, title: t('watch.title') });
}

export function registerWatchMenus(): () => void {
  const off = [
    contextMenus.register('watchlist.row', rowMenu),
    contextMenus.register('watchlist.rows', rowsMenu),
    contextMenus.register('search.hit', hitMenu),
    contextMenus.register('watchlist.section', sectionMenu),
    contextMenus.register('watchlist.group', groupMenu),
    contextMenus.register('watchlist.header', headerMenu),
    contextMenus.register('watchlist.item', itemMenu),
    contextMenus.register(['chart.empty', 'chart.series', 'legend.symbol'], (x) => [{ id: 'watch', order: 45, items: [x.chart && addToMenu([x.chart.symbol])] }]),
  ];
  return () => off.forEach((f) => f());
}
