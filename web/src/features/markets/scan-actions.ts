import { charts } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuProvider } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { catalog } from '../../indicators/catalog';
import { indicatorsOf } from '../../indicators/manager';
import { sameId } from '../../indicators/other-names';
import { writeText } from '../../ui/clipboard';
import { saveFile } from '../../ui/download';
import { panels } from '../../panels/registry';
import { deepEqual } from '../../core/equal';
import { toCsv } from '../paper/csv';
import { rowCode } from './format';
import { chooseIndicator, openInputs, openScanCondition, setupName, visibleColumns } from './scan-bar';
import { choose, columnName, PRICE_COLUMNS, valueOf, valueText, type ScannedRow } from './scan-model';
import { scanner, scanSetup } from './scan-state';
import { symbolSections, symbolsSections } from './symbol-menu';

interface Arg {
  column?: string;
  up?: boolean;
  by?: number;
  row?: ScannedRow;
  symbol?: string;
}
const read = (raw: unknown): Arg => (raw ?? {}) as Arg;
const named = (key: string): string => columnName(scanner.columns, key);
/** Rows with every number the scan gave, however the table rounds it */
function exportCsv(): void {
  const cols = visibleColumns();
  const { rows } = choose(scanner.columns, scanner.rows, scanSetup.look());
  const head = [named('symbol'), t('mkt.col.name'), ...cols.map(named)];
  const day = new Date().toISOString().slice(0, 16).replace('T', '-');
  const body = rows.map((r) => [rowCode(r), r.name ?? '', ...cols.map((c) => valueOf(scanner.columns, r, c))]);
  saveFile(`${setupName().replace(/[^\p{L}\p{N}]+/gu, '-')}-${day}.csv`, new Blob([toCsv(head, body)], { type: 'text/csv;charset=utf-8' }));
}

const list = (): Command[] => {
  const hidden = { category: 'view', hidden: true } as const;
  const has = (): boolean => scanner.current && scanner.rows.length > 0;
  return [
    { ...hidden, id: 'scan.choose', title: 'scan.choose', icon: 'indicators', run: chooseIndicator },
    { ...hidden, id: 'scan.inputs', title: 'scan.inputs', icon: 'settings', when: () => (catalog.get(scanSetup.get().id)?.inputs.length ?? 0) > 0, run: openInputs },
    { ...hidden, id: 'scan.run', title: 'scan.run', icon: 'play', when: () => scanSetup.get().id !== '', run: () => (scanner.running ? scanner.stop() : void scanner.run()) },
    { ...hidden, id: 'scan.reset', title: 'mkt.reset', icon: 'x', run: () => scanSetup.setLook({ where: [] }) },
    { ...hidden, id: 'scan.export', title: 'mkt.export', icon: 'download', when: has, run: exportCsv },
    {
      ...hidden,
      id: 'scan.sort',
      title: 'mkt.sort.down',
      icon: 'sort',
      checked: (raw) => {
        const { column, up } = read(raw);
        const s = scanSetup.look();
        return up !== undefined && s.sort === column && s.up === up;
      },
      run: (raw) => {
        const { column, up } = read(raw);
        const s = scanSetup.look();
        if (column) scanSetup.setLook({ sort: column, up: up ?? (s.sort === column ? !s.up : column === 'symbol') });
      },
    },
    { ...hidden, id: 'scan.unsort', title: 'scan.unsort', checked: () => scanSetup.look().sort === '', run: () => scanSetup.setLook({ sort: '', up: false }) },
    {
      ...hidden,
      id: 'scan.column',
      title: 'mkt.column.hide',
      icon: 'x',
      checked: (raw) => visibleColumns().includes(read(raw).column ?? ''),
      when: (raw) => visibleColumns().length > 1 || visibleColumns()[0] !== read(raw).column,
      run: (raw) => {
        const { column = '' } = read(raw);
        const cols = visibleColumns();
        scanSetup.setLook({ cols: cols.includes(column) ? cols.filter((c) => c !== column) : [...cols, column] });
      },
    },
    { ...hidden, id: 'scan.columnsAuto', title: 'scan.columns.auto', checked: () => scanSetup.look().cols === undefined, run: () => scanSetup.setLook({ cols: undefined }) },
    {
      ...hidden,
      id: 'scan.columnMove',
      title: 'mkt.column.left',
      icon: 'chevron-left',
      when: (raw) => {
        const { column = '', by = 0 } = read(raw);
        const cols = visibleColumns();
        const at = cols.indexOf(column);
        return at >= 0 && at + by >= 0 && at + by < cols.length;
      },
      run: (raw) => {
        const { column = '', by = 0 } = read(raw);
        const cols = visibleColumns();
        const at = cols.indexOf(column);
        cols.splice(at + by, 0, ...cols.splice(at, 1));
        scanSetup.setLook({ cols });
      },
    },
    {
      ...hidden,
      id: 'scan.condition',
      title: 'mkt.condition',
      icon: 'filter',
      run: (raw) => {
        const { column } = read(raw);
        const at = [...document.querySelectorAll<HTMLElement>('.scan-bar [data-pill="add"], .scan-side-what')].find((el) => el.getClientRects().length > 0);
        if (at && column) openScanCondition(at, column);
      },
    },
    {
      ...hidden,
      id: 'scan.beside',
      title: 'scan.beside',
      icon: 'panes',
      run: () => {
        panels.open('scan');
        commands.run('markets.close');
      },
    },
    {
      ...hidden,
      id: 'scan.copyRow',
      title: 'mkt.copyRow',
      icon: 'copy',
      run: (raw) => {
        const { row } = read(raw);
        const { reply, columns, of } = scanner;
        return row && reply && writeText([rowCode(row), row.name, ...visibleColumns().map((c) => valueText(columns, reply, c, valueOf(columns, row.scan, c), of?.tf ?? '1D'))].join('\t'));
      },
    },
    {
      ...hidden,
      id: 'scan.chart',
      title: 'scan.chart',
      icon: 'indicators',
      run: (raw) => {
        const { symbol } = read(raw);
        const c = charts.active();
        const { of } = scanner;
        if (!symbol || !c || !of) return;
        charts.host?.setSymbol(symbol, c);
        if (c.tf !== of.tf) charts.host?.setInterval(of.tf, c);
        // The same with the same inputs is there already, from the row before.
        const there = indicatorsOf(c)?.list().some((x) => sameId(x.id, of.id) && deepEqual(x.inputs ?? {}, of.inputs ?? {}));
        if (!there) commands.run('indicator.add', { chart: c, id: of.id, name: of.name, inputs: of.inputs });
        commands.run('markets.close');
      },
    },
  ];
};

const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });

/** Beside what every row of a stock has: see `stockMenu` in menus.ts */
const rowMenu: MenuProvider = (x) => {
  const { row, from } = x.data as { row: ScannedRow; from: string };
  if (from !== 'pine') return [];
  return [
    { id: 'open', order: 10, items: [cmd('scan.chart', { symbol: row.symbol })] },
    { id: 'edit', order: 50, items: [cmd('scan.copyRow', { row })] },
  ];
};

const headerMenu: MenuProvider = (x) => {
  const { column } = x.data as { column: string };
  const own = column !== 'symbol';
  const entry = (c: string): ContextEntry => cmd('scan.column', { column: c }, { label: named(c), icon: '', keepOpen: true });
  return [
    { id: 'sort', order: 10, items: [cmd('scan.sort', { column, up: true }, { label: 'mkt.sort.up', icon: 'arrow-up' }), cmd('scan.sort', { column, up: false }, { label: 'mkt.sort.down', icon: 'arrow-down' }), cmd('scan.unsort')] },
    { id: 'filter', order: 20, items: [own && cmd('scan.condition', { column })] },
    {
      id: 'place',
      order: 40,
      items: [
        own && cmd('scan.columnMove', { column, by: -1 }),
        own && cmd('scan.columnMove', { column, by: 1 }, { label: 'mkt.column.right', icon: 'chevron-right' }),
        { label: 'mkt.columns', icon: 'cols', submenu: [cmd('scan.columnsAuto'), 'separator', ...PRICE_COLUMNS.map(entry), 'separator', ...scanner.columns.map((c) => entry(c.key))] },
      ],
    },
    { id: 'file', order: 80, items: [cmd('scan.export')] },
    { id: 'remove', order: 90, items: [own && cmd('scan.column', { column }, { checked: false, danger: true })] },
  ];
};

/** A row beside the chart */
const sideMenu: MenuProvider = (x) => {
  const { row } = (x.data ?? {}) as { row?: ScannedRow };
  if (!row) return symbolsSections(x.ids ?? []);
  return [...symbolSections(row.symbol, row.price), { id: 'open', order: 10, items: [cmd('scan.chart', { symbol: row.symbol })] }, { id: 'edit', order: 50, items: [cmd('scan.copyRow', { row })] }];
};

let users = 0;
let off: Array<() => void> = [];
/** Commands and menus of the Pine screener, as long as its page or its panel is there */
export function registerScan(): () => void {
  if (users++ === 0) off = [commands.register(list()), contextMenus.register('markets.stock', rowMenu, { order: 1 }), contextMenus.register('scan.header', headerMenu), contextMenus.register('scan.row', sideMenu)];
  let there = true;
  return () => {
    if (!there) return;
    there = false;
    if (--users === 0) off.forEach((f) => f());
  };
}
