import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../../../core/contextmenu';
import type { CellData } from '../menus';
import type { TileHandle } from './handle';

export interface TileParts {
  cmd(command: string, arg: object, look?: object): ContextEntry;
  cell(text: string): ContextEntry | false;
  log(x: MenuContext, a: object): ContextEntry | false;
  script(x: MenuContext, a: object): MenuSection;
}

/** The menu of a tile: a cell or a head of its table, or its chart */
export function registerTileMenu({ cmd, cell, log, script }: TileParts): () => void {
  return contextMenus.register('script.tile', (x) => {
    const { shown, col, text, el } = (x.data ?? {}) as Partial<CellData & { shown: TileHandle }>;
    if (!shown) return [];
    const a = { chart: x.chart, ids: x.ids };
    const all = { ...a, shown: [shown] };
    const marked = document.getSelection()?.toString() ?? '';
    const table = shown.kind === 'table';
    const columns = shown.columns?.() ?? [];
    return [
      {
        id: 'copy',
        order: 10,
        items: [
          marked !== '' && cmd('output.copyMarked', { text: marked }),
          cell(text ?? ''),
          marked === '' && Boolean(text?.trim()) && cmd('output.mark', { el }),
          cmd('output.copy', all, table ? {} : { label: 'output.tiles.copyChart' }),
          cmd('output.export', all),
        ],
      },
      {
        id: 'sort',
        order: 20,
        items: [
          ...(col === null || col === undefined ? [] : (['desc', 'asc'] as const).map((dir) => cmd('output.sort', { shown: [shown], sort: { col, dir } }, { label: `output.tiles.sort.${dir}`, icon: dir === 'asc' ? 'arrow-up' : 'arrow-down' }))),
          Boolean(shown.sort) && cmd('output.sort', { shown: [shown], sort: null }, { icon: 'undo' }),
        ],
      },
      {
        id: 'view',
        order: 30,
        items: [
          columns.length > 1 && {
            label: 'output.tiles.columns',
            icon: 'cols',
            submenu: columns.map((c) => cmd('output.tile.column', { shown: [shown], col: c.col }, { label: c.title || String(c.col + 1), toggle: true })),
          },
          Boolean(shown.zoomed) && cmd('output.tile.reset', { shown: [shown] }),
        ],
      },
      { id: 'log', order: 40, items: [log(x, a)] },
      script(x, a),
    ];
  });
}
