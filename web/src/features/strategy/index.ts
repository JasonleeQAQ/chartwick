import type { ChartController } from '../../chart/controller';
import { registerChartPlugin } from '../../chart/plugins';
import { commands } from '../../core/commands';
import { indicatorsOf, PREVIEW } from '../../indicators/manager';
import { rowExtras } from '../../indicators/legend-row';
import { panels } from '../../panels/registry';
import { isPhone } from '../../ui/dom';
import { pineHost } from '../pine/host';
import { list } from './commands';
import { StrategyMarksPlugin, StrategyWatchPlugin } from './marks';
import { registerStrategyMenus } from './menus';
import './messages';
import './strategy.css';
import { strategyLegend } from './summary';

/** Is it the script that is written right now, where the tester would take the place of the text? The editor offers the way to it. */
function inEditor(key: string, c: ChartController): boolean {
  if (!panels.isOpen('pine') || panels.get('pine')?.area !== panels.get('tester')?.area) return false;
  const id = indicatorsOf(c)?.get(key)?.id;
  return key === PREVIEW || id === pineHost.get()?.script.id;
}

/** The arrows on the chart, the result in the legend, and the watch for new strategies. Called once for the life of the page. */
export function addStrategyPlugins(): void {
  rowExtras.push({
    values: (r) => strategyLegend(r.strategy),
    actions: (r) => (r.strategy ? [{ id: 'report', icon: 'strategy', tip: 'strategy.open', command: 'strategy.open' }] : []),
  });
  registerChartPlugin(() => new StrategyMarksPlugin());
  // A small screen would lose sight of the chart; there the legend shows the result and opens the tester.
  registerChartPlugin(() => new StrategyWatchPlugin((key, c) => !isPhone() && !inEditor(key, c) && panels.open('tester')));
}

/** Strategy tester: what a strategy would have done on past bars. Nothing here is a real order. Its panel is in app/features.ts. */
export function registerStrategy(): () => void {
  const off = [commands.register(list), registerStrategyMenus()];
  return () => off.reverse().forEach((f) => f());
}
