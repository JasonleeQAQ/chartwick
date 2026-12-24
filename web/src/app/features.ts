import '../chart/setup';
import { registerChartPlugin } from '../chart/plugins';
import { charts } from '../chart/host';
import '../features/news/icons';
import '../features/strategy/icons';
import { contextMenus } from '../core/contextmenu';
import { registerDockedSettings } from '../indicators/docked-panel';
import { IndicatorManager } from '../indicators/manager';
import { workspace } from '../layout/workspace';
import { indicatorApi } from '../net/market';
import { panelEntry, panels, type PanelDef } from '../panels/registry';
import { isPhone } from '../ui/dom';
import { createWatchlistPanel } from '../panels/watchlist/panel';
import { complete } from './complete';

registerChartPlugin(() => new IndicatorManager(indicatorApi));

/** All panels but the watchlist show what app/later.ts brings, and come with it (panel-views.ts), also when they are open from the start. */
const later = (id: keyof typeof import('./panel-views').views): PanelDef['create'] => (host) => complete.then(async () => (await import('./panel-views')).views[id](host));

/**
 * What the workspace is made of besides the charts. A new feature gets a line here: its commands
 * and menus, its panels (their code goes into panel-views.ts), or a chart plugin above. All of this is loaded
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
      create: later('details'),
    }),
    panels.register({
      id: 'alerts',
      title: 'panel.alerts',
      icon: 'alarm',
      area: 'right',
      order: 20,
      create: later('alerts'),
    }),
    panels.register({
      id: 'hot',
      title: 'panel.hot',
      icon: 'flame',
      area: 'right',
      spare: true,
      order: 22,
      create: later('hot'),
    }),
    panels.register({
      id: 'screen',
      title: 'panel.screen',
      icon: 'funnel',
      area: 'right',
      movable: true,
      width: 380,
      spare: true,
      order: 23,
      create: later('screen'),
    }),
    panels.register({
      id: 'scan',
      title: 'scan.title',
      icon: 'filter',
      area: 'right',
      movable: true,
      width: 340,
      spare: true,
      order: 23,
      create: later('scan'),
    }),
    panels.register({
      id: 'calendar',
      title: 'panel.calendar',
      icon: 'calendar',
      area: 'right',
      spare: true,
      order: 24,
      create: later('calendar'),
    }),
    panels.register({
      id: 'objects',
      title: 'panel.objects',
      icon: 'layers',
      area: 'right',
      order: 30,
      create: later('objects'),
    }),
    panels.register({
      id: 'data',
      title: 'panel.data',
      icon: 'table',
      keys: ['Alt+D'],
      area: 'right',
      spare: true,
      order: 40,
      create: later('data'),
    }),
    panels.register({
      id: 'news',
      title: 'panel.news',
      icon: 'newspaper',
      area: 'right',
      spare: true,
      order: 42,
      create: later('news'),
    }),
    panels.register({
      id: 'depth',
      title: 'panel.depth',
      icon: 'ladder',
      keys: ['Shift+D'],
      area: 'right',
      spare: true,
      order: 45,
      create: later('depth'),
    }),
    panels.register({
      id: 'pine',
      title: 'panel.pine',
      icon: 'code',
      area: 'bottom',
      movable: true,
      order: 10,
      create: later('pine'),
    }),
    panels.register({
      id: 'output',
      title: 'panel.output',
      icon: 'table',
      // A phone shows it as a sheet over the chart.
      area: isPhone() ? 'right' : 'bottom',
      movable: true,
      spare: true,
      order: 12,
      create: later('output'),
    }),
    panels.register({
      id: 'tester',
      title: 'panel.tester',
      icon: 'strategy',
      area: 'bottom',
      order: 15,
      create: later('tester'),
    }),
    panels.register({
      id: 'paper',
      title: 'panel.paper',
      icon: 'trade',
      area: 'bottom',
      order: 20,
      create: later('paper'),
    }),
    registerDockedSettings(),
    // From anything on the chart to its place in the list of objects; pointless while that list is open.
    contextMenus.register(['chart.empty', 'chart.series', 'legend.symbol', 'chart.pane'], () => [{ id: 'objects', order: 50, items: [panelEntry('objects')] }]),
    contextMenus.register(['indicator', 'legend.indicator'], () => [{ id: 'objects', order: 85, items: [panelEntry('objects')] }]),
  ];
  return () => off.reverse().forEach((f) => f());
}
