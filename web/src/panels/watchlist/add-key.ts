import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { contextMenus, type MenuSection } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { isPhone } from '../../ui/dom';
import { addToMenu } from './menus';

/** What stands in the submenu "add to" of other menus, here as a menu of its own */
function lists(symbol: string): MenuSection[] {
  const sub = addToMenu([symbol]);
  // The sheet of a phone has a title.
  const out: MenuSection[] = [{ id: '0', order: 0, items: [!isPhone() && { header: 'watch.addTo' }] }];
  for (const it of sub && 'submenu' in sub ? sub.submenu : []) {
    if (it === 'separator') out.push({ id: String(out.length), order: out.length, items: [] });
    else out[out.length - 1].items.push(it);
  }
  return out;
}

/** Ctrl+Alt+W: which list the symbol of the chart goes to. */
export function registerAddKey(): () => void {
  const off = [
    commands.register({
      id: 'watchlist.pick',
      title: 'watch.addTo',
      category: 'panel',
      icon: 'star',
      keys: ['Mod+Alt+W'],
      when: () => charts.active() !== null,
      run: () => {
        const chart = charts.active();
        if (!chart) return;
        const name = chart.root.querySelector('.legend-title') ?? chart.root;
        const r = name.getBoundingClientRect();
        const y = name === chart.root ? r.top + 40 : r.bottom + 4;
        contextMenus.open({ target: 'watchlist.pick', chart, title: `${t('watch.addTo')}: ${shortSymbol(chart.symbol)}`, x: r.left, y, origin: 'keyboard' });
      },
    }),
    contextMenus.register('watchlist.pick', (x) => (x.chart ? lists(x.chart.symbol) : [])),
  ];
  return () => off.forEach((f) => f());
}
