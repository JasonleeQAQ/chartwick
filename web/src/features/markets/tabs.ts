const TAB = 'chartwick.markets.tab';
export const TABS = ['start', 'world', 'screener', 'heatmap', 'movers', 'pine', 'list', 'news', 'calendar', 'yields', 'options', 'graphs', 'portfolio', 'economy'] as const;
export type TabId = (typeof TABS)[number];
export const TAB_ICONS: Record<TabId, string> = { start: 'house', world: 'globe', screener: 'filter', heatmap: 'treemap', movers: 'sort', pine: 'indicators', list: 'table', news: 'newspaper', calendar: 'calendar', yields: 'percent', options: 'options', graphs: 'graphs', portfolio: 'portfolio', economy: 'globe' };
/** The names in the bar: the economies are a page of "World". */
export const NAMED = TABS.filter((id) => id !== 'economy');
export const nameFor = (id: TabId): TabId => (id === 'economy' ? 'world' : id);
/** The stocks of other countries, by the names the server has for them */
export const ABROAD = ['hk', 'cn', 'jp'] as const;
export type AbroadId = (typeof ABROAD)[number];
export type MarketId = 'stocks' | AbroadId | 'funds' | 'coins' | 'pairs' | 'pools';
export const isAbroad = (id: MarketId): id is AbroadId => ABROAD.some((x) => x === id);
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
