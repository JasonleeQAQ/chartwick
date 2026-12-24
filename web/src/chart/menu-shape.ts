import type { ContextEntry, MenuSection } from '../core/contextmenu';

/**
 * Many features add to the menus of the chart. So that such a menu fits on the screen of a laptop, only what is
 * needed often stands in it; the rest is in submenus. Here is said what stands where: a feature adds an entry
 * as before, and one that is not named here goes to the submenu "More".
 */
export interface Fold {
  label: string;
  icon?: string;
  /** Names as in `Slot`; a line stands between two of them in brackets */
  slots: string[][];
}
/** The id of a command, the label of a submenu, or `#id`: what is left of that section */
type Slot = string | Fold;

const REST = '*';
export type Shape = Array<{ id: string; slots: Slot[] }>;

const REMOVE: Fold = {
  label: 'menu.objects',
  icon: 'layers',
  slots: [['panel.objects', 'ind.tpl', 'indicator.allToLayout'], ['drawing.showHidden', 'drawing.lockAll', 'drawing.hideAll', 'indicator.hideAll'], ['drawing.removeAll', 'indicator.removeAll', 'compare.removeAll'], ['#remove']],
};
const SYMBOL = ['watch.addTo', 'note.edit', 'portfolio.add', 'graphs.add'];

/** With a finger what is rare goes to "More", so that the menu needs no scrolling. */
const forTouch = (shape: Shape): Shape => shape.map((b) => ({ ...b, slots: b.slots.filter((s) => s !== 'paper.oco.menu') }));

/** With a finger: symbol, interval and type have their buttons in the bar above, so they make room here. */
const withoutBar = (shape: Shape): Shape =>
  forTouch(shape).flatMap((b) => {
    if (b.id === 'symbol') return [];
    if (b.id !== 'more') return [b];
    return [{ ...b, slots: b.slots.map((s) => (typeof s === 'object' && s.label === 'menu.symbol' ? { ...s, slots: [['symbol.search', 'chart.interval', 'menu.chartType'], ...s.slots] } : s)) }];
  });

/** The menu of an empty place */
export const GENERAL: Shape = [
  { id: 'alert', slots: ['alert.create', 'alert.new.print'] },
  { id: 'trade', slots: ['paper.at', 'paper.order', 'panel.depth'] },
  { id: 'settings', slots: ['chart.settings', 'paper.oco.menu', 'paper.menu'] },
  { id: 'view', slots: ['chart.reset', 'chart.zoomBack', 'price.copy', 'indicator.paste', 'drawing.paste', 'compare.paste', 'drawing.split'] },
  { id: 'add', slots: ['indicator.add', 'drawing.place', 'replay.fromHere', 'replay.menu'] },
  {
    id: 'more',
    slots: [
      { label: 'menu.look', icon: 'eye', slots: [['menu.chartType', 'menu.show', 'menu.template'], ['portfolio.marks'], ['chart.crosshair.lock'], ['#look']] },
      REMOVE,
      { label: 'menu.arrange', icon: 'layout', slots: [['#cell'], ['layout.left']] },
      { label: 'menu.more', icon: 'ellipsis', slots: [['chart.goTo', 'edit.undo', 'edit.redo'], ['compare.add', ...SYMBOL], ['menu.image'], [REST]] },
    ],
  },
];

export const GENERAL_TOUCH: Shape = forTouch(GENERAL);

/** The menu of the bars, and of the symbol in the legend */
export const BARS: Shape = [
  { id: 'alert', slots: ['alert.create', 'alert.new.print'] },
  { id: 'trade', slots: ['paper.at', 'paper.order', 'panel.depth'] },
  { id: 'settings', slots: ['chart.settings', 'paper.oco.menu', 'paper.menu'] },
  { id: 'symbol', slots: ['symbol.search', 'chart.interval', 'menu.chartType'] },
  { id: 'copy', slots: ['price.copy', 'indicator.paste', 'drawing.paste', 'drawing.split'] },
  { id: 'add', slots: ['indicator.add', 'compare.add', 'replay.fromHere', 'replay.menu'] },
  {
    id: 'more',
    slots: [
      { label: 'menu.typeOptions', icon: 'type-candles', slots: [['#level'], ['#session'], ['#profile'], ['#type']] },
      { label: 'menu.symbol', icon: 'info', slots: [['symbol.info', 'symbol.copy'], SYMBOL, ['indicator.financials', 'det.metrics', 'convert.currency', 'convert.unit', 'options.payoff'], ['#symbol']] },
      { label: 'menu.look', icon: 'eye', slots: [['menu.statusLine', 'menu.priceLine', 'menu.scale'], ['menu.order', 'menu.pane'], ['portfolio.marks'], ['#look']] },
      { label: 'menu.more', icon: 'ellipsis', slots: [['panel.objects'], ['chart.table', 'chart.csv', 'chart.series.copy'], [REST]] },
      'chart.series.hide',
    ],
  },
];

export const BARS_TOUCH: Shape = withoutBar(BARS);

/** An indicator by touch: what is done with it most, and what the desktop has as buttons in the legend, before all that is rare */
export const INDICATOR_TOUCH: Shape = [
  { id: 'first', slots: ['indicator.settings', 'indicator.visible', 'indicator.remove'] },
  { id: 'alert', slots: ['#alert', '#on'] },
  { id: 'own', slots: [REST] },
  { id: 'look', slots: ['#look', '#pane'] },
  { id: 'more', slots: [{ label: 'menu.more', icon: 'ellipsis', slots: [['#copy'], ['#settings'], ['#about', '#objects']] }] },
  { id: 'remove', slots: ['#remove'] },
];

/** An empty place of an indicator's pane: in the order of the main chart, then what is about the pane */
export const PANE: Shape = [
  { id: 'alert', slots: ['alert.create'] },
  { id: 'settings', slots: ['chart.settings'] },
  { id: 'view', slots: ['chart.reset', 'price.copy', 'indicator.paste', 'drawing.paste'] },
  { id: 'add', slots: ['drawing.place'] },
  { id: 'look', slots: ['menu.scale', 'chart.crosshair.lock', 'panel.objects', REST] },
  { id: 'pane', slots: ['#pane'] },
  { id: 'remove', slots: ['#remove'] },
];

/** The scale at the side: how it counts first, then what can be done at the price */
export const PRICE_AXIS: Shape = [
  { id: 'scale', slots: ['#view', 'chart.scale.auto', 'chart.scale.lockRatio', 'chart.scale.ratio', 'chart.scale.priceOnly', 'chart.scale.invert'] },
  { id: 'mode', slots: ['#mode', '#convert'] },
  { id: 'price', slots: ['alert.create', 'price.copy', 'drawing.place', { label: 'menu.trade', icon: 'trade', slots: [['paper.at', 'paper.order', 'paper.oco.menu'], ['#trade']] }] },
  { id: 'look', slots: ['menu.labels', 'menu.lines', 'chart.plus', { label: 'menu.more', icon: 'ellipsis', slots: [['chart.scale.left', 'chart.scale.right', 'scale.merge'], ['cmd.session', 'chart.adj', 'chart.backAdjust'], [REST]] }] },
  { id: 'settings', slots: ['#settings'] },
];

/** By touch the ways to count that are rare are behind "More": the alert and the line at the price are seen without scrolling. */
export const PRICE_AXIS_TOUCH: Shape = [
  { id: 'scale', slots: ['#view', 'chart.scale.auto', '#mode'] },
  { id: 'price', slots: ['alert.create', 'price.copy', 'drawing.place', { label: 'menu.trade', icon: 'trade', slots: [['paper.at', 'paper.order', 'paper.oco.menu'], ['#trade']] }] },
  {
    id: 'look',
    slots: [
      'chart.scale.invert',
      '#convert',
      'menu.labels',
      'menu.lines',
      { label: 'menu.more', icon: 'ellipsis', slots: [['chart.scale.lockRatio', 'chart.scale.ratio', 'chart.scale.priceOnly', 'chart.plus'], ['chart.scale.left', 'chart.scale.right', 'scale.merge'], ['cmd.session', 'chart.adj', 'chart.backAdjust'], [REST]] },
    ],
  },
  { id: 'settings', slots: ['#settings'] },
];

/** One drawing or several */
export const DRAWING: Shape = [
  { id: 'lost', slots: ['#lost'] },
  { id: 'alert', slots: ['#alert'] },
  { id: 'manage', slots: ['#settings', '#remove'] },
  { id: 'tool', slots: ['#trade', '#tool'] },
  { id: 'look', slots: ['#look'] },
  { id: 'copy', slots: ['drawing.clone', 'drawing.cut', 'drawing.copy', 'drawing.group', 'drawing.ungroup'] },
  { id: 'more', slots: [{ label: 'dr.sync', icon: 'link', slots: [['#sync']] }, { label: 'menu.more', icon: 'ellipsis', slots: [['panel.objects', 'drawing.goTo'], ['dr.movePane', 'drawing.paste', 'drawing.leaveGroup'], [REST]] }] },
];

/** An indicator: its curve, its line in the legend, its row in the object tree */
export const INDICATOR: Shape = [
  { id: 'alert', slots: ['#alert'] },
  { id: 'manage', slots: ['indicator.settings', 'indicator.points', 'indicator.visible', 'indicator.remove'] },
  { id: 'own', slots: ['#strategy', '#range', '#price', '#level', '#session', '#profile', '#output'] },
  { id: 'copy', slots: ['indicator.addOn', 'indicator.copy', 'indicator.clone', 'indicator.toLayout'] },
  { id: 'look', slots: ['ind.order', 'ind.move', 'ind.pinScale.now', 'ind.intervals', 'menu.pane', '#look'] },
  { id: 'more', slots: ['indicator.source', { label: 'menu.more', icon: 'ellipsis', slots: [['panel.objects', 'markets.scanWith'], ['indicator.favorite', 'ind.tpl'], ['indicator.about', 'indicator.reset'], [REST]] }] },
];

/** By touch what is done with a drawing most comes before how it looks, which its bar has too. */
export const DRAWING_TOUCH: Shape = [
  { id: 'first', slots: ['#settings', '#alert', '#remove'] },
  { id: 'tool', slots: ['#trade', '#tool'] },
  { id: 'look', slots: ['#look'] },
  { id: 'copy', slots: ['drawing.clone', 'drawing.copy', { label: 'dr.sync', icon: 'link', slots: [['#sync']] }, { label: 'menu.more', icon: 'ellipsis', slots: [['drawing.cut', 'drawing.group', 'drawing.ungroup'], ['panel.objects', 'drawing.goTo'], ['dr.movePane', 'drawing.paste', 'drawing.leaveGroup'], [REST]] }] },
];

/** A symbol of the watchlist */
export const WATCH_ROW: Shape = [
  { id: 'flag', slots: ['#flag'] },
  { id: 'open', slots: ['#open'] },
  { id: 'alert', slots: ['alert.create', 'watchlist.compare', '#alert'] },
  { id: 'place', slots: ['#place', 'note.edit', 'symbol.copy'] },
  { id: 'more', slots: ['#touch', { label: 'menu.more', icon: 'ellipsis', slots: [['watchlist.label'], ['#list'], [REST]] }] },
  { id: 'remove', slots: ['#remove'] },
];

/** By touch a tap has opened it already: what else can be done with it comes first, the other ways to open it are folded. */
export const WATCH_ROW_TOUCH: Shape = [
  { id: 'flag', slots: ['#flag'] },
  { id: 'alert', slots: ['alert.create', 'note.edit'] },
  { id: 'place', slots: ['#place', '#touch', '#remove'] },
  {
    id: 'more',
    slots: [
      { label: 'menu.open', icon: 'chart', slots: [['#open']] },
      { label: 'menu.more', icon: 'ellipsis', slots: [['watchlist.compare', '#alert'], ['symbol.copy', 'watchlist.label'], ['#list'], [REST]] },
    ],
  },
];

/** The head and the empty part of the watchlist */
export const WATCH_LIST: Shape = [
  { id: 'add', slots: ['#add', '#alert'] },
  { id: 'view', slots: ['#view'] },
  { id: 'edit', slots: ['#edit'] },
  { id: 'lists', slots: ['watchlist.openDialog', 'watchlist.new', 'watch.hot', { label: 'menu.more', icon: 'ellipsis', slots: [['#list'], ['watchlist.copy', 'watchlist.export', 'watchlist.import', 'watchlist.unflagAll'], [REST]] }] },
];

/** On a phone all of it is longer than the screen: what is done to the list as a whole is folded. */
export const WATCH_LIST_TOUCH: Shape = [
  { id: 'add', slots: ['#add', '#alert'] },
  { id: 'view', slots: ['#view'] },
  {
    id: 'lists',
    slots: ['watchlist.openDialog', { label: 'menu.more', icon: 'ellipsis', slots: [['#edit'], ['#list'], ['watchlist.new', 'watch.hot', 'watchlist.import', 'watchlist.unflagAll'], [REST]] }],
  },
];

/** The head of one column: what is about it, then how the list looks; the list itself is behind "More" */
export const WATCH_COLUMN: Shape = [
  { id: 'column', slots: ['#column'] },
  { id: 'view', slots: ['#view'] },
  { id: 'more', slots: [{ label: 'menu.more', icon: 'ellipsis', slots: [['#add', '#alert'], ['#list'], ['#edit'], ['#lists'], [REST]] }] },
];

const keyOf = (i: ContextEntry): string | undefined => ('command' in i ? i.command : 'submenu' in i ? i.label : undefined);
const real = (i: MenuSection['items'][number]): i is ContextEntry => Boolean(i);

/** Puts what the features offer into the places of a shape; nothing is lost. */
export function shaped(shape: Shape, sections: MenuSection[]): MenuSection[] {
  const left = sections.map((s) => ({ id: s.id, items: s.items.filter(real) }));
  const take = (slot: string): ContextEntry[] => {
    if (slot.startsWith('#')) return left.filter((s) => s.id === slot.slice(1)).flatMap((s) => s.items.splice(0));
    return left.flatMap((s) => {
      const mine = s.items.filter((i) => keyOf(i) === slot);
      s.items = s.items.filter((i) => !mine.includes(i));
      return mine;
    });
  };
  // Those with a name first, so that what is left of a section does not take them along.
  const named = new Map<string, ContextEntry[]>();
  const slots = shape.flatMap((b) => b.slots.flatMap((s) => (typeof s === 'string' ? [s] : s.slots.flat())));
  for (const pass of [false, true]) for (const s of slots) if (s !== REST && s.startsWith('#') === pass && !named.has(s)) named.set(s, take(s));
  named.set(REST, left.flatMap((s) => s.items));

  const fold = (f: Fold): ContextEntry[] => {
    const groups = f.slots.map((g) => g.flatMap((s) => named.get(s) ?? [])).filter((g) => g.length > 0);
    // One alone needs no submenu around it.
    if (groups.flat().length < 2) return groups.flat();
    return [{ label: f.label, icon: f.icon, submenu: groups.flatMap((g, i): Array<ContextEntry | 'separator'> => (i > 0 ? ['separator', ...g] : g)) }];
  };
  return shape.map((b, i) => ({ id: b.id, order: 10 * (i + 1), items: b.slots.flatMap((s) => (typeof s === 'string' ? (named.get(s) ?? []) : fold(s))) }));
}
