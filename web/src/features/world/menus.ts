import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuProvider } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { addToMenu, flagMenu } from '../../panels/watchlist/menus';
import { writeText } from '../../ui/clipboard';
import { saveFile } from '../../ui/download';
import { toast } from '../../ui/toast';
import { chartsMenu } from '../markets/menus';
import { toCsv, toTabs } from '../paper/csv';
import { nextSort, type SortId } from './model';
import { GROUP_IDS, type GroupId } from './places';
import { view } from './state';
import type { Table } from './view';

interface Arg {
  group?: GroupId;
  col?: SortId;
  up?: boolean;
}
const read = (raw: unknown): Arg => (raw ?? {}) as Arg;
const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });

export interface RowData {
  symbol: string;
  /** Its line as text */
  text: string;
  price?: number;
}

const tableCommands = (table: () => Table): Command[] => {
  const hidden = { category: 'view', hidden: true } as const;
  const has = (): boolean => table().rows.length > 0;
  return [
    { ...hidden, id: 'world.group', title: 'world.group', checked: (raw) => view.get().group === read(raw).group, run: (raw) => view.set({ group: read(raw).group }) },
    {
      ...hidden,
      id: 'world.sort',
      title: 'mkt.sort.down',
      icon: 'sort',
      checked: (raw) => {
        const { col, up } = read(raw);
        const { sort } = view.get();
        return up !== undefined && sort?.by === col && sort?.up === up;
      },
      run: (raw) => {
        const { col, up } = read(raw);
        if (col) view.set({ sort: up === undefined ? nextSort(view.get().sort, col) : { by: col, up } });
      },
    },
    { ...hidden, id: 'world.order', title: 'world.order', icon: 'list', when: () => view.get().sort !== null, run: () => view.set({ sort: null }) },
    {
      ...hidden,
      id: 'world.copy',
      title: 'world.copy',
      icon: 'copy',
      when: has,
      run: async () => {
        const x = table();
        await writeText([x.head, ...x.rows].map(toTabs).join('\n'));
        toast({ title: t('det.copied'), timeout: 1500 });
      },
    },
    {
      ...hidden,
      id: 'world.export',
      title: 'mkt.export',
      icon: 'download',
      when: has,
      run: () => {
        const x = table();
        saveFile(`${view.get().group}-${new Date().toISOString().slice(0, 10)}.csv`, new Blob([toCsv(x.head, x.rows)], { type: 'text/csv;charset=utf-8' }));
      },
    },
  ];
};

const rowMenu: MenuProvider = (x) => {
  const { symbol, text, price } = x.data as RowData;
  const a = { symbol };
  return [
    { id: 'flag', order: 5, items: [cmd('watchlist.flag', a), flagMenu([symbol])] },
    { id: 'open', order: 10, items: [cmd('markets.chart', a), chartsMenu(symbol), cmd('markets.newCell', a), cmd('symbol.openTab', a), cmd('symbol.info', a)] },
    { id: 'alert', order: 30, items: [cmd('alert.create', { symbol, price }, { label: 'alert.new.on', vars: { symbol: shortSymbol(symbol) } }), cmd('markets.compare', a)] },
    { id: 'place', order: 40, items: [addToMenu([symbol])] },
    { id: 'edit', order: 50, items: [cmd('note.edit', a), cmd('symbol.copy', a), cmd('details.copy', { text }, { label: 'mkt.copyRow' })] },
  ];
};

/** Rows of a market, in the table and on the start page */
export const registerWorldRows = (): (() => void) => contextMenus.register('world.row', rowMenu);

const headerMenu: MenuProvider = (x) => {
  const { col } = (x.data ?? {}) as { col?: SortId };
  return [
    { id: 'sort', order: 10, items: [...(col ? [cmd('world.sort', { col, up: true }, { label: 'mkt.sort.up', icon: 'arrow-up' }), cmd('world.sort', { col, up: false }, { label: 'mkt.sort.down', icon: 'arrow-down' })] : []), cmd('world.order')] },
    { id: 'look', order: 20, items: GROUP_IDS.map((group) => cmd('world.group', { group }, { label: `world.group.${group}`, icon: '' })) },
    { id: 'edit', order: 50, items: [cmd('world.copy'), cmd('markets.refresh')] },
    { id: 'file', order: 80, items: [cmd('world.export')] },
  ];
};

export function registerWorldMenus(table: () => Table): () => void {
  const off = [commands.register(tableCommands(table)), registerWorldRows(), contextMenus.register('world.header', headerMenu)];
  return () => off.forEach((f) => f());
}
