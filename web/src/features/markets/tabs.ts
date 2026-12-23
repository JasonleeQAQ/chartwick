const TAB = 'chartwick.markets.tab';
export const TABS = ['start', 'world', 'screener', 'heatmap', 'movers', 'pine', 'list', 'calendar', 'yields', 'options', 'graphs', 'portfolio', 'economy'] as const;
export type TabId = (typeof TABS)[number];
/** The names in the bar: the economies are a page of "World". */
export const NAMED = TABS.filter((id) => id !== 'economy');
export const nameFor = (id: TabId): TabId => (id === 'economy' ? 'world' : id);
export type MarketId = 'stocks' | 'funds' | 'coins' | 'pairs' | 'pools';
/** Those that are only a table: they have no heatmap, movers or overview. */
export type TableOnly = 'pairs' | 'pools';
export const isTableOnly = (id: MarketId): id is TableOnly => id === 'pairs' || id === 'pools';

/** The page this device showed last */
export const lastTab = {
  get(): TabId {
    try {
      return TABS.find((x) => x === localStorage.getItem(TAB)) ?? 'start';
    } catch {
      return 'start';
    }
  },
  set(id: TabId): void {
    try {
      localStorage.setItem(TAB, id);
    } catch {
      // A browser without storage opens the first page.
    }
  },
};
