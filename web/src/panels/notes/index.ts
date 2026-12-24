import { argOf, chartOf, charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { contextMenus, type MenuContext, type MenuSection } from '../../core/contextmenu';
import { formatPrice, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { quotes } from '../../net/market';
import { writeText } from '../../ui/clipboard';
import { confirmDialog } from '../../ui/dialog';
import { toast } from '../../ui/toast';
import { addToMenu, flagMenu } from '../watchlist/menus';
import type { NoteMenu } from './all';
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
      keysFor: (raw) => [undefined, charts.active()?.symbol].includes(argOf(raw).symbol),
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
    commands.register([
      { id: 'note.all', title: 'note.all', category: 'panel', icon: 'note', run: async () => (await import('./all')).openAllNotes() },
      { id: 'note.open', title: 'watch.open', category: 'panel', icon: 'chart', hidden: true, run: (raw) => (raw as NoteMenu).open() },
      {
        id: 'note.copy',
        title: 'note.copy',
        category: 'panel',
        icon: 'copy',
        hidden: true,
        when: (raw) => Boolean((raw as Partial<NoteMenu> | undefined)?.text),
        run: async (raw) => {
          await writeText((raw as NoteMenu).text);
          toast({ title: t('det.copied'), timeout: 1500 });
        },
      },
      {
        id: 'note.delete',
        title: 'note.delete',
        category: 'panel',
        icon: 'trash',
        hidden: true,
        run: async (raw) => {
          const { symbol } = raw as NoteMenu;
          const seen = notes.get(symbol) ?? null;
          if (!(await confirmDialog({ title: t('note.title', { symbol: shortSymbol(symbol) }), message: t('note.delete.ask', { symbol: shortSymbol(symbol) }), confirm: t('common.delete'), danger: true }))) return;
          await notes.write(symbol, '', [], seen).catch((err: Error) => toast({ title: t('note.failed', { error: err.message }), kind: 'error' }));
        },
      },
    ]),
    contextMenus.register('note.item', (x) => {
      const arg = x.data as NoteMenu;
      return [
        { id: 'open', order: 10, items: [{ command: 'note.edit', arg: { symbol: arg.symbol }, label: 'note.show' }, { command: 'note.open', arg }] },
        { id: 'place', order: 40, items: [addToMenu([arg.symbol]), flagMenu([arg.symbol])] },
        { id: 'edit', order: 50, items: [{ command: 'note.copy', arg }, { command: 'symbol.copy', arg: { symbol: arg.symbol } }] },
        { id: 'remove', order: 90, items: [{ command: 'note.delete', arg, danger: true }] },
      ];
    }),
    contextMenus.register('watchlist.header', () => [{ id: 'lists', order: 80, items: [{ command: 'note.all' }] }]),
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
