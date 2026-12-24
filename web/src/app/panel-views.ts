import type { PanelDef } from '../panels/registry';

/**
 * How each panel is made, by its id in features.ts. Here and not there, as each import() costs the first screen the names
 * of all files behind it.
 */
export const views = {
  details: async (host) => (await import('../panels/details/view')).createDetails(host),
  alerts: async (host) => (await import('../panels/alerts/panel')).createAlertsPanel(host),
  hot: async (host) => (await import('../features/markets/hot-panel')).createHotPanel(host),
  screen: async (host) => (await import('../features/markets/screen-panel')).createScreenPanel(host),
  scan: async (host) => (await import('../features/markets/scan-panel')).createScanPanel(host),
  calendar: async (host) => (await import('../features/world/today-panel')).createTodayPanel(host),
  objects: async (host) => (await import('../panels/objecttree/panel')).createObjectTree(host),
  data: async (host) => (await import('../chart/readout/panel')).createDataWindow(host),
  news: async (host) => (await import('../features/news/panel')).createNewsPanel(host),
  depth: async (host) => (await import('../features/depth/view')).createDepthPanel(host),
  pine: async (host) => (await import('../features/pine/panel')).createPinePanel(host),
  output: async (host) => (await import('../features/output/panel')).createOutputPanel(host),
  tester: async (host) => (await import('../features/strategy/panel')).createTesterPanel(host),
  paper: async (host) => (await import('../features/paper/panel')).createPaperPanel(host),
} satisfies Record<string, PanelDef['create']>;
