import { contextMenus, type CommandEntry, type ContextEntry, type MenuContext, type MenuSection } from '../../core/contextmenu';
import { seenTables, tableKey } from '../../indicators/draw/table';
import { isUserScript } from '../../indicators/chosen';
import * as edits from '../../indicators/edits';
import { indicatorsOf, type TablePlace } from '../../indicators/manager';
import type { TableObject } from '../../net/types';
import type { TableHandle } from './commands';
import { logsOf } from './source';
import { registerTileMenu } from './tiles/menus';

const cmd = (command: string, arg: object, look: Partial<CommandEntry> = {}): ContextEntry => ({ command, arg, ...look });
const PLACES: Array<[TablePlace, string]> = [['chart', 'chart'], ['below', 'panes'], ['hidden', 'eye-off']];

/** What is told about a cell of the panel */
export interface CellData {
  shown: TableHandle;
  /** Of the column under the pointer: its number, when its rows can be sorted by it */
  col: number | null;
  text: string;
  el: Element;
}

const short = (text: string): string => {
  const s = text.replace(/\s+/g, ' ').trim();
  return s.length > 24 ? `${s.slice(0, 23)}…` : s;
};
const cellItem = (text: string): ContextEntry | false => text.trim() !== '' && cmd('output.copyCell', { text }, { vars: { text: short(text) } });

const scriptItems = (x: MenuContext, a: object): MenuSection => {
  const own = isUserScript(indicatorsOf(x.chart)?.get(x.ids?.[0] ?? '')?.id ?? '');
  return { id: 'script', order: 80, items: [cmd('output.source', a, { label: own ? 'ind.edit' : 'ind.source' }), cmd('indicator.settings', a, { label: 'output.settings' })] };
};
const logItem = (x: MenuContext, a: object): ContextEntry | false => x.chart !== undefined && logsOf(x.chart, x.ids?.[0] ?? '').length > 0 && cmd('output.open', { ...a, view: 'log' }, { label: 'output.log', icon: 'list' });

/** A table over the bars */
function onChart(x: MenuContext): MenuSection[] {
  const { table, cell } = (x.data ?? {}) as { table?: string; cell?: { col: number; row: number } };
  const found: TableObject | undefined = seenTables(indicatorsOf(x.chart)?.raw(x.ids?.[0] ?? '')?.tables).find((t) => tableKey(t) === table);
  const text = found?.cells.find((c) => c.col === cell?.col && c.row === cell.row)?.text ?? '';
  const a = { chart: x.chart, ids: x.ids };
  // All there is for the indicator, one step further away.
  const rest = contextMenus.sections({ ...x, target: 'indicator' }).flatMap((s): Array<ContextEntry | 'separator'> => {
    const items = s.items.filter((i): i is ContextEntry => Boolean(i));
    return items.length > 0 ? ['separator', ...items] : [];
  });
  return [
    { id: 'place', order: 10, items: [cmd('output.place', { ...a, to: 'below' }, { label: 'ind.tables.below', icon: 'panes' }), cmd('output.place', { ...a, to: 'hidden' }, { label: 'ind.tables.hidden', icon: 'eye-off' })] },
    { id: 'copy', order: 20, items: [cmd('output.copy', { ...a, table }), cellItem(text), cmd('output.export', { ...a, table })] },
    { id: 'log', order: 30, items: [logItem(x, a)] },
    scriptItems(x, a),
    { id: 'rest', order: 90, items: [{ label: 'output.script', icon: 'indicators', submenu: rest.slice(1) }] },
  ];
}

/** A cell of a table in the panel, or what is around it */
function inPanel(x: MenuContext): MenuSection[] {
  const { shown, col, text, el } = (x.data ?? {}) as Partial<CellData>;
  const a = { chart: x.chart, ids: x.ids };
  const all = { ...a, shown: shown && [shown] };
  const marked = document.getSelection()?.toString() ?? '';
  return [
    { id: 'copy', order: 10, items: [marked !== '' && cmd('output.copyMarked', { text: marked }), cellItem(text ?? ''), marked === '' && Boolean(text?.trim()) && cmd('output.mark', { el }), cmd('output.copy', all), cmd('output.export', all)] },
    {
      id: 'sort',
      order: 20,
      items: [
        ...(col === null || col === undefined ? [] : (['desc', 'asc'] as const).map((dir) => cmd('output.sort', { shown: [shown], sort: { col, dir } }, { label: `output.sort.${dir}`, icon: dir === 'asc' ? 'arrow-up' : 'arrow-down' }))),
        Boolean(shown?.sort) && cmd('output.sort', { shown: [shown], sort: null }, { icon: 'undo' }),
      ],
    },
    { id: 'place', order: 30, items: [cmd('output.place', { ...a, to: 'chart' }, { label: 'output.back', icon: 'chart' }), cmd('output.place', { ...a, to: 'hidden' }, { label: 'ind.tables.hidden', icon: 'eye-off' })] },
    { id: 'log', order: 40, items: [logItem(x, a)] },
    scriptItems(x, a),
  ];
}

const places = (now: TablePlace, a: object): ContextEntry => ({
  label: 'output.tables',
  icon: 'table',
  submenu: PLACES.map(([to, icon]) => cmd('output.place', { ...a, to }, { label: `output.at.${to}`, icon, checked: to === now })),
});

/** From the legend, the line on the chart, and the name in the panel */
function onScript(x: MenuContext): MenuSection[] {
  const key = x.ids?.[0] ?? '';
  const a = { chart: x.chart, ids: x.ids };
  const m = indicatorsOf(x.chart);
  const tiles = Boolean(m?.raw(key)?.tiles?.length) && cmd('output.open', { ...a, view: 'tiles' }, { label: 'output.tiles', icon: 'tiles' });
  return [{ id: 'output', order: 58, items: [tiles, m?.raw(key)?.tables?.length ? places(edits.tablesAt(m, key), a) : null, logItem(x, a)] }];
}

export function registerOutputMenus(): () => void {
  const off = [
    contextMenus.register('script.table', onChart),
    contextMenus.register('script.output', inPanel),
    registerTileMenu({ cmd, cell: cellItem, log: logItem, script: scriptItems }),
    contextMenus.register(['indicator', 'legend.indicator', 'script.tab'], onScript),
    contextMenus.register('script.tab', (x) => {
      const a = { chart: x.chart, ids: x.ids };
      const tables = Boolean(indicatorsOf(x.chart)?.raw(x.ids?.[0] ?? '')?.tables?.length);
      return [
        { id: 'copy', order: 60, items: tables ? [cmd('output.copy', a), cmd('output.export', a)] : [] },
        scriptItems(x, a),
        { id: 'remove', order: 90, items: [cmd('indicator.remove', a, { danger: true })] },
      ];
    }),
  ];
  return () => off.forEach((f) => f());
}
