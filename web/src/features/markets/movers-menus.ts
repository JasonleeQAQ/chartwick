import { contextMenus, type ContextEntry, type MenuProvider } from '../../core/contextmenu';
import { addToMenu } from '../../panels/watchlist/menus';
import { hasChart } from './coins';
import { mt } from './market';
import { groupArg } from './state';
import type { GroupRow, StockRow } from './types';

const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });

const listMenu: MenuProvider = (x) => {
  const { id, rows } = x.data as { id: string; rows: StockRow[] };
  const symbols = rows.map((r) => r.symbol).filter(hasChart);
  return [
    { id: 'open', order: 10, items: [cmd('markets.showAll', { preset: id })] },
    { id: 'place', order: 40, items: symbols.length > 0 ? [addToMenu(symbols)] : [] },
    { id: 'edit', order: 50, items: [cmd('markets.copyList', { rows })] },
  ];
};

const groupMenu: MenuProvider = (x) => {
  const { group } = x.data as { group: GroupRow };
  const a = groupArg(group);
  return [
    { id: 'open', order: 10, items: [cmd('markets.toScreener', a), 'sector' in a && cmd('markets.toHeatmap', a, { label: mt('mkt.toHeatmap') })] },
    { id: 'edit', order: 50, items: [cmd('markets.copyGroup', { group })] },
  ];
};

export const moverMenus = (): Array<() => void> => [contextMenus.register('markets.list', listMenu), contextMenus.register('markets.group', groupMenu)];
