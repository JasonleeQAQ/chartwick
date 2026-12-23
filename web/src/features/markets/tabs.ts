const TAB = 'chartwick.markets.tab';
export const TABS = ['screener', 'heatmap', 'movers', 'pine', 'list', 'calendar', 'yields'] as const;
export type TabId = (typeof TABS)[number];
export type MarketId = 'stocks' | 'funds' | 'coins';

/** The page this device showed last */
export const lastTab = {
  get(): TabId {
    try {
      return TABS.find((x) => x === localStorage.getItem(TAB)) ?? 'screener';
    } catch {
      return 'screener';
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
