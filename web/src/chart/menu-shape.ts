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
type Shape = Array<{ id: string; slots: Slot[] }>;

const REMOVE: Fold = {
  label: 'menu.objects',
  icon: 'layers',
  slots: [['panel.objects', 'ind.tpl', 'indicator.allToLayout'], ['drawing.showHidden', 'drawing.lockAll', 'drawing.hideAll', 'indicator.hideAll'], ['drawing.removeAll', 'indicator.removeAll', 'compare.removeAll'], ['#remove']],
};
const SYMBOL = ['watch.addTo', 'note.edit', 'portfolio.add', 'graphs.add'];

/** The menu of an empty place */
export const GENERAL: Shape = [
  { id: 'alert', slots: ['alert.create'] },
  { id: 'trade', slots: ['paper.at', 'paper.order', 'panel.depth'] },
  { id: 'settings', slots: ['chart.settings', 'paper.menu'] },
  { id: 'view', slots: ['chart.reset', 'chart.zoomBack', 'price.copy', 'indicator.paste', 'drawing.paste', 'compare.paste'] },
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

/** The menu of the bars, and of the symbol in the legend */
export const BARS: Shape = [
  { id: 'alert', slots: ['alert.create'] },
  { id: 'trade', slots: ['paper.at', 'paper.order', 'panel.depth'] },
  { id: 'settings', slots: ['chart.settings', 'paper.menu'] },
  { id: 'symbol', slots: ['symbol.search', 'chart.interval', 'menu.chartType'] },
  { id: 'copy', slots: ['price.copy', 'indicator.paste', 'drawing.paste'] },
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
