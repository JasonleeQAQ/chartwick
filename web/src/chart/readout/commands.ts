import { commands } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { onChart } from '../commands';
import './messages';

export function registerReadout(): () => void {
  const off = [
    commands.register([
      onChart('chart.table', 'cmd.table', async (c) => (await import('./table')).openTableView(c), { icon: 'table', need: (c) => c.data.length > 0 && !c.loading }),
      onChart('chart.csv', 'cmd.csv', async (c) => (await import('./csv')).openExport(c), { icon: 'download', need: (c) => c.data.length > 0 && !c.loading }),
    ]),
    contextMenus.register(['chart.series', 'legend.symbol'], (x) => [
      { id: 'objects', order: 50, items: ['chart.table', 'chart.csv'].map((command) => ({ command, arg: { chart: x.chart } })) },
    ]),
  ];
  return () => off.forEach((f) => f());
}
