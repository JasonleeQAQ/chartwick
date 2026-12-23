import { registerChartPlugin } from '../../chart/plugins';
import { commands } from '../../core/commands';
import { rowExtras } from '../../indicators/legend-row';
import { panels } from '../../panels/registry';
import { isPhone } from '../../ui/dom';
import { list } from './commands';
import { StrategyMarksPlugin, StrategyWatchPlugin } from './marks';
import { registerStrategyMenus } from './menus';
import './messages';
import './strategy.css';
import { strategyLegend } from './summary';

/** The arrows on the chart, the result in the legend, and the watch for new strategies. Called once for the life of the page. */
export function addStrategyPlugins(): void {
  rowExtras.push({
    values: (r) => strategyLegend(r.strategy),
    actions: (r) => (r.strategy ? [{ id: 'report', icon: 'strategy', tip: 'strategy.open', command: 'strategy.open' }] : []),
  });
  registerChartPlugin(() => new StrategyMarksPlugin());
  // A small screen would lose sight of the chart; there the legend shows the result and opens the tester.
  registerChartPlugin(() => new StrategyWatchPlugin(() => !isPhone() && panels.open('tester')));
}

/** Strategy tester: what a strategy would have done on past bars. Nothing here is a real order. Its panel is in app/features.ts. */
export function registerStrategy(): () => void {
  const off = [commands.register(list), registerStrategyMenus()];
  return () => off.reverse().forEach((f) => f());
}
