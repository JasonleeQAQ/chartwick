import type { Command } from '../../core/commands';
import type { MenuProvider } from '../../core/contextmenu';
import type { View } from './page';
import { isFiltered, keyOf, withoutCondition, type Screen } from './model';
import { screen } from './state';

/** The filters beside the conditions, by the name of their button */
const FILTERS = { sector: 'sectors', index: 'index', list: 'list', venue: 'venues', industry: 'industries', country: 'countries' } as const satisfies Record<string, keyof Screen>;
const isFilter = (name: string): name is keyof typeof FILTERS => Object.hasOwn(FILTERS, name);

/** Whether the filter leaves anything out, or the condition is there */
export const isUsed = (s: Screen, name: string): boolean => (isFilter(name) ? s[FILTERS[name]].length > 0 : s.where.some((w) => keyOf(w) === name));
/** The screen without one of its filters or conditions */
export const without = (s: Screen, name: string): Partial<Screen> => (isFilter(name) ? { [FILTERS[name]]: name === 'list' ? '' : [] } : { where: withoutCondition(s, name).where });

/** `data` of the menu on a button above the table */
export interface FilterData {
  name: string;
}
const nameOf = (raw: unknown): string => (raw as FilterData | undefined)?.name ?? '';

export const filterCommands = (view: () => View | null): Command[] => [
  {
    id: 'markets.filterOpen',
    title: 'mkt.filter.change',
    category: 'view',
    icon: 'filter',
    hidden: true,
    // What opens lies below the button, as with a click on it.
    run: (raw) => {
      const name = CSS.escape(nameOf(raw));
      view()?.el.querySelector<HTMLElement>(`[data-cond="${name}"] .mk-pill-main, button[data-pill="${name}"]`)?.click();
    },
  },
  { id: 'markets.filterOff', title: 'mkt.condition.remove', category: 'view', icon: 'x', hidden: true, when: (raw) => isUsed(screen.get(), nameOf(raw)), run: (raw) => screen.set(without(screen.get(), nameOf(raw))) },
];

export const filterMenu: MenuProvider = (x) => [
  { id: 'open', order: 10, items: [{ command: 'markets.filterOpen', arg: x.data }] },
  { id: 'place', order: 40, items: [{ command: 'markets.addCondition' }] },
  { id: 'remove', order: 90, items: [isUsed(screen.get(), nameOf(x.data)) && { command: 'markets.filterOff', arg: x.data }, isFiltered(screen.get()) && { command: 'markets.reset' }] },
];
