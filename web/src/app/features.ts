import '../chart/setup';
import { registerChartPlugin } from '../chart/plugins';
import { charts } from '../chart/host';
import '../features/paper/icons';
import '../features/strategy/icons';
import { contextMenus } from '../core/contextmenu';
import { IndicatorManager } from '../indicators/manager';
import { workspace } from '../layout/workspace';
import { indicatorApi } from '../net/market';
import { panelEntry, panels, type PanelDef } from '../panels/registry';
import { createWatchlistPanel } from '../panels/watchlist/panel';
import { complete } from './complete';

registerChartPlugin(() => new IndicatorManager(indicatorApi));

/** For panels that show what app/later.ts brings, when they are open from the start. */
const later = (create: PanelDef['create']): PanelDef['create'] => (host) => complete.then(() => create(host));

/**
 * What the workspace is made of besides the charts. A new feature gets a line here: its commands
 * and menus, its panels (with import() for the code), or a chart plugin above. All of this is loaded
 * before the first bars are asked for, and there is a limit to its size (vite.config.ts): what the
 * first picture can do without goes into later.ts.
 */
export function registerFeatures(): () => void {
  const off = [
    panels.register({
      id: 'watchlist',
      title: 'watch.title',
      icon: 'list',
      area: 'right',
      order: 10,
      create: (host) =>
        createWatchlistPanel(host, {
          symbol: () => charts.active()?.symbol ?? '',
          onChange: (fn) => workspace.events.on('active', fn),
        }),
    }),
    panels.register({
      id: 'details',
      title: 'panel.details',
      icon: 'info',
      area: 'right',
      order: 15,
      create: later(async (host) => (await import('../panels/details/view')).createDetails(host)),
    }),
    panels.register({
      id: 'alerts',
      title: 'panel.alerts',
      icon: 'alarm',
      area: 'right',
      order: 20,
      create: later(async (host) => (await import('../panels/alerts/panel')).createAlertsPanel(host)),
    }),
    panels.register({
      id: 'objects',
      title: 'panel.objects',
      icon: 'layers',
      area: 'right',
      order: 30,
      create: later(async (host) => (await import('../panels/objecttree/panel')).createObjectTree(host)),
    }),
    panels.register({
      id: 'data',
      title: 'panel.data',
      icon: 'table',
      keys: ['Alt+D'],
      area: 'right',
      spare: true,
      order: 40,
      create: later(async (host) => (await import('../chart/readout/panel')).createDataWindow(host)),
    }),
    panels.register({
      id: 'depth',
      title: 'panel.depth',
      icon: 'ladder',
      keys: ['Shift+D'],
      area: 'right',
      spare: true,
      order: 45,
      create: later(async (host) => (await import('../features/depth/view')).createDepthPanel(host)),
    }),
    panels.register({
      id: 'pine',
      title: 'panel.pine',
      icon: 'code',
      area: 'bottom',
      movable: true,
      order: 10,
      create: later(async (host) => (await import('../features/pine/panel')).createPinePanel(host)),
    }),
    panels.register({
      id: 'tester',
      title: 'panel.tester',
      icon: 'strategy',
      area: 'bottom',
      order: 15,
      create: later(async (host) => (await import('../features/strategy/panel')).createTesterPanel(host)),
    }),
    panels.register({
      id: 'paper',
      title: 'panel.paper',
      icon: 'trade',
      area: 'bottom',
      order: 20,
      create: later(async (host) => (await import('../features/paper/panel')).createPaperPanel(host)),
    }),
    // From anything on the chart to its place in the list of objects; pointless while that list is open.
    contextMenus.register(['chart.empty', 'chart.series', 'legend.symbol', 'chart.pane', 'indicator', 'legend.indicator'], () => [
      { id: 'objects', order: 50, items: [panelEntry('objects')] },
    ]),
  ];
  return () => off.reverse().forEach((f) => f());
}
