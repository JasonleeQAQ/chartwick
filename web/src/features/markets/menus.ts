import { commands } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuProvider } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { workspace } from '../../layout/workspace';
import { addToMenu, flagMenu } from '../../panels/watchlist/menus';
import { pageCommands } from './actions';
import { screenCommandIds } from './bar';
import { sectorName } from './format';
import { hasChart } from './coins';
import { hasGroups, hasReports, isPlain, isReportSet } from './bar';
import { FUNDAMENTAL_SET_IDS, periodOf, PERIODS } from './fundamental';
import { periodChoices, periodName, reportEntries } from './fundamental-view';
import { colName, market, mt } from './market';
import { isNumber, presetIds, setIds, type PresetId } from './model';
import { pinMenu } from './pins';
import { poolOf } from './pools';
import { moverMenus } from './movers-menus';
import { REFRESHES } from './refreshes';
import { screenCommands } from './screen-actions';
import { openedAs, recent, screens } from './screens';
import type { View } from './page';
import { heat, HEAT_PART_IDS, heatParts, SPANS, type HeatPart } from './state';
import { isTableOnly, NAMED, TAB_ICONS, type TabId } from './tabs';
import { groupEntries } from './technical-view';
import { displayEntries } from './display';
import { countryCommands, countryEntry } from './countries';
import { lengthMenu, ownEntries } from './params-menu';
import { chartEntries, tilesMenu } from './tiles';
import type { StockRow } from './types';

const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });

/** The charts of the layout by place, when there are several. */
export const chartsMenu = (symbol: string): ContextEntry | false => {
  const places = workspace.places();
  return (
    places.length > 1 && {
      label: 'layout.openIn',
      icon: 'layout',
      submenu: places.map((p, to) => cmd('markets.chart', { symbol, to }, { label: 'layout.place', icon: '', vars: { n: to + 1, symbol: shortSymbol(p.symbol), tf: p.tf } })),
    }
  );
};

const ICONS: Record<HeatPart, string> = { set: 'list', size: 'maximize', layout: 'grid', color: 'eye', group: 'layers', palette: 'template', title: '', value: '' };
const heatItems = (): ContextEntry[] => [
  ...HEAT_PART_IDS.map((part) => ({
    label: mt(`heat.${part}`),
    icon: ICONS[part],
    submenu: heatParts()[part].map((value) => cmd('markets.heat', { [part]: value }, { label: mt(`heat.${part}.${value}`) })),
  })),
  {
    label: 'heat.span',
    icon: 'scale',
    submenu: [...SPANS[heat.get().color]].sort((a, b) => a - b).map((span) => cmd('markets.heat', { span }, { label: heat.get().color === 'relVolume' ? `${span}×` : `${span}%` })),
  },
];
const pictureItems = (): ContextEntry[] => [cmd('markets.heatSave'), cmd('markets.heatCopy')];
const zoomItems = (sector: string | undefined): Array<ContextEntry | false> => [
  heat.get().only !== '' ? cmd('markets.heat', { only: '' }, { label: mt('heat.back'), icon: 'chevron-left', checked: false }) : Boolean(sector) && cmd('markets.heat', { only: sector }, { label: mt('heat.zoom'), icon: 'treemap', checked: false }),
  cmd('markets.toScreener', { sector }),
];

/** Of a coin nobody trades here for dollars, and of a pool: there is no symbol to do anything with. */
const bareMenu = (row: StockRow, sector: string, from: TabId): ReturnType<MenuProvider> => [
  { id: 'open', order: 10, items: poolOf(row.symbol) ? [cmd('markets.poolPage', { symbol: row.symbol })] : [] },
  { id: 'edit', order: 50, items: [poolOf(row.symbol) !== undefined && cmd('markets.poolAddress', { symbol: row.symbol }), cmd('markets.copyRow', { row })] },
  { id: 'look', order: 60, items: from === 'heatmap' ? [...zoomItems(sector), ...heatItems()] : [cmd(from === 'movers' ? 'markets.toScreener' : 'markets.sector', { sector, tab: from }, { label: 'mkt.only.sector', vars: { name: sectorName(sector) } })] },
  { id: 'picture', order: 80, items: from === 'heatmap' ? pictureItems() : [] },
];

const stockMenu: MenuProvider = (x) => {
  const { row, from } = x.data as { row: StockRow; from: TabId };
  const { symbol } = row;
  const a = { symbol };
  const sector = row.sector ?? 'other';
  const onMap = from === 'heatmap';
  if (!hasChart(symbol)) return bareMenu(row, sector, from);
  return [
    { id: 'flag', order: 5, items: [cmd('watchlist.flag', a), flagMenu([symbol])] },
    { id: 'open', order: 10, items: [cmd('markets.chart', a), chartsMenu(symbol), cmd('markets.newCell', a), cmd('symbol.openTab', a), cmd('symbol.info', a)] },
    { id: 'alert', order: 30, items: [cmd('alert.create', { symbol, price: row.price }), cmd('markets.compare', a)] },
    { id: 'place', order: 40, items: [addToMenu([symbol])] },
    { id: 'edit', order: 50, items: [cmd('note.edit', a), cmd('symbol.copy', a), from !== 'pine' && !onMap && cmd('markets.copyRow', { row })] },
    { id: 'look', order: 60, items: onMap ? [...zoomItems(sector), ...heatItems()] : [from !== 'pine' && cmd(from === 'movers' ? 'markets.toScreener' : 'markets.sector', { sector, tab: from }, { label: 'mkt.only.sector', vars: { name: sectorName(sector) } }), from === 'screener' && countryEntry(row), ...(from === 'screener' ? chartEntries() : [])] },
    { id: 'picture', order: 80, items: onMap ? pictureItems() : [] },
  ];
};

const columnEntry = (c: string): ContextEntry => cmd('markets.column', { column: c }, { label: colName(c), icon: '', keepOpen: true });

const setEntry = (set: string): ContextEntry => cmd('markets.columnSet', { set }, { label: `mkt.set.${set}` });
/** The period of a column of the companies' reports: of this one, of all, or one more beside it */
const periodMenu = (column: string): ContextEntry | false =>
  periodOf(column) !== undefined && {
    label: 'mkt.period',
    icon: 'clock',
    submenu: [
      ...periodChoices(column).map(({ period }) => cmd('markets.columnPeriod', { column, period }, { label: periodName(period), icon: '' })),
      'separator',
      ...periodChoices(column).filter(({ id }) => id !== column).map(({ period }) => cmd('markets.columnPeriod', { column, period, how: 'beside' }, { label: t(`mkt.period.beside.${period}`), icon: '' })),
      'separator',
      ...PERIODS.map((period) => cmd('markets.columnPeriod', { column, period, how: 'all' }, { label: t(`mkt.period.all.${period}`), icon: '' })),
    ],
  };

const headerMenu: MenuProvider = (x) => {
  const { column } = x.data as { column: string };
  const own = column !== 'symbol';
  return [
    { id: 'sort', order: 10, items: [cmd('markets.sort', { column, up: true }, { label: 'mkt.sort.up', icon: 'arrow-up' }), cmd('markets.sort', { column, up: false }, { label: 'mkt.sort.down', icon: 'arrow-down' })] },
    { id: 'filter', order: 20, items: [isNumber(column) && cmd('markets.condition', { column }), periodMenu(column), lengthMenu(column)] },
    {
      id: 'place',
      order: 40,
      items: [
        own && cmd('markets.columnMove', { column, by: -1 }, { icon: 'chevron-left' }),
        own && cmd('markets.columnMove', { column, by: 1 }, { label: 'mkt.column.right', icon: 'chevron-right' }),
        own && cmd('markets.columnMove', { column, by: -99 }, { label: 'mkt.column.first' }),
        own && cmd('markets.columnMove', { column, by: 99 }, { label: 'mkt.column.last' }),
        { label: 'mkt.columns', icon: 'cols', submenu: [...market.now.columns.filter(isPlain).map(columnEntry), ...(hasReports() ? reportEntries(columnEntry) : []), ...(hasGroups() ? groupEntries(columnEntry) : []), ...ownEntries(columnEntry)] },
        hasReports() && { label: 'mkt.set.reports', icon: 'cols', submenu: FUNDAMENTAL_SET_IDS.map(setEntry) },
        ...setIds(market.now).filter((set) => !isReportSet(set)).map(setEntry),
      ],
    },
    { id: 'look', order: 60, items: [...chartEntries(), ...displayEntries(), !isTableOnly(market.id) && cmd('markets.asHeatmap'), cmd('markets.bar', undefined, { toggle: true })] },
    { id: 'file', order: 80, items: [cmd('markets.export')] },
    { id: 'remove', order: 90, items: [own && cmd('markets.column', { column }, { checked: false, danger: true })] },
  ];
};

/** Several rows of the table */
const stocksMenu: MenuProvider = (x) => {
  const all = x.ids ?? [];
  const symbols = all.filter(hasChart);
  if (symbols.length === 0) return [];
  return [
    { id: 'flag', order: 5, items: [cmd('watchlist.flag', { symbols }), flagMenu(symbols)] },
    { id: 'alert', order: 30, items: [cmd('markets.compareAll', { symbols })] },
    { id: 'place', order: 40, items: [addToMenu(symbols)] },
    { id: 'edit', order: 50, items: [cmd('markets.copySymbols', { symbols })] },
  ];
};

/** The name of the screen */
const screenMenu: MenuProvider = () => {
  const last = recent.list();
  const open = (arg: { preset: PresetId } | { id: string; name: string }): ContextEntry => cmd('markets.screen', arg, { label: 'preset' in arg ? mt(`mkt.preset.${arg.preset}`) : arg.name, icon: '' });
  const own = screens.list().map((d) => open({ id: d.id, name: d.data.name }));
  return [
    { id: 'screen', order: 10, items: screenCommandIds().map((id) => cmd(id)) },
    {
      id: 'open',
      order: 30,
      items: [
        last.length > 0 && { label: 'mkt.screens.recent', icon: 'clock', submenu: last.map(open) },
        own.length > 0 && { label: 'mkt.screens.own', icon: 'folder', submenu: own },
        { label: 'mkt.screens.preset', icon: 'template', submenu: presetIds(market.now).map((preset) => open({ preset })) },
      ],
    },
    { id: 'remove', order: 90, items: [openedAs().own && cmd('markets.deleteScreen', undefined, { danger: true })] },
  ];
};

const refreshMenu: MenuProvider = () => [
  { id: 'open', order: 10, items: [cmd('markets.refresh')] },
  { id: 'look', order: 60, items: REFRESHES.map((seconds) => cmd('markets.every', { seconds }, { label: `mkt.every.${seconds}` })) },
];

/** A name in the bar, or a place of the page without a menu of its own */
export interface PageData {
  tab: TabId;
  /** The page that is open */
  here: TabId | null;
}
const pageMenu: MenuProvider = (x) => {
  const { tab, here } = x.data as PageData;
  const go = (id: TabId, look: object): ContextEntry => cmd('markets.view', { tab: id }, { icon: TAB_ICONS[id], ...look });
  return [
    { id: 'open', order: 10, items: [tab !== here ? go(tab, { label: 'mkt.page.open', vars: { name: t(`mkt.tab.${tab}`) } }) : tab !== 'pine' && cmd('markets.refresh')] },
    { id: 'view', order: 70, items: [{ label: 'mkt.page.other', icon: 'globe', submenu: NAMED.map((id) => go(id, { label: `mkt.tab.${id}`, checked: id === here })) }] },
    { id: 'end', order: 95, items: [cmd('markets.close', undefined, { label: 'mkt.back' })] },
  ];
};

const heatMenu: MenuProvider = (x) => [
  { id: 'open', order: 10, items: zoomItems((x.data as { sector?: string }).sector) },
  { id: 'look', order: 60, items: heatItems() },
  { id: 'picture', order: 80, items: pictureItems() },
];

/** Menus and commands of the page, as long as it is open */
export function registerPageMenus(view: () => View | null): () => void {
  const off = [
    commands.register(pageCommands(view)),
    commands.register(screenCommands(view)),
    commands.register(countryCommands()),
    contextMenus.register('markets.stocks', stocksMenu),
    contextMenus.register('markets.refresh', refreshMenu),
    contextMenus.register('markets.page', pageMenu),
    contextMenus.register('markets.screen', screenMenu),
    contextMenus.register('markets.pin', pinMenu),
    contextMenus.register('markets.stock', stockMenu),
    contextMenus.register('markets.header', headerMenu),
    contextMenus.register('markets.charts', tilesMenu),
    contextMenus.register('markets.heat', heatMenu),
    ...moverMenus(),
  ];
  return () => off.forEach((f) => f());
}
