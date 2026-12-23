import { argOf, chartOf, charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { contextMenus, type MenuContext, type MenuSection } from '../../core/contextmenu';
import { formatPrice } from '../../core/format';
import { quotes } from '../../net/market';
import './messages';
import { registerPictureMenu } from './picture-menu';
import { notes } from './service';

const entry = (symbol: string | undefined, arg: object): MenuSection => ({
  id: 'watch',
  order: 45,
  items: [symbol !== undefined && { command: 'note.edit', arg, label: notes.get(symbol) ? 'note.show' : 'note.edit' }],
});

export function registerNotes(): () => void {
  const off = [
    commands.register({
      id: 'note.edit',
      title: 'note.edit',
      category: 'panel',
      icon: 'note',
      keys: ['Alt+N'],
      when: (raw) => argOf(raw).symbol !== undefined || chartOf(raw) !== null,
      run: async (raw) => {
        const c = chartOf(raw);
        const symbol = argOf(raw).symbol ?? c?.symbol;
        if (!symbol) return;
        const own = c?.symbol === symbol ? c.lastClose : undefined;
        const last = quotes.get(symbol)?.last;
        (await import('./dialog')).openNote(symbol, own !== undefined && c ? c.formatPrice(own) : last === undefined ? undefined : formatPrice(last), c?.symbol === symbol ? c : charts.host?.all().find((x) => x.symbol === symbol));
      },
    }),
    contextMenus.register(['chart.empty', 'chart.series', 'legend.symbol'], (x: MenuContext) => [entry(x.chart?.symbol, { chart: x.chart })]),
    contextMenus.register('watchlist.row', (x) => {
      const { symbol } = x.data as { symbol: string };
      return [entry(symbol, { symbol })];
    }),
    contextMenus.register('details.block', (x) => {
      const { symbol, large } = x.data as { symbol: string; large?: boolean };
      return large ? [] : [{ ...entry(symbol, { symbol }), order: 25 }];
    }),
    registerPictureMenu(),
    notes.start(),
  ];
  return () => off.forEach((f) => f());
}
