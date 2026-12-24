import type { ChartController } from '../../chart/controller';
import { argOf, chartOf, type ChartArg } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { seenTables, tableKey } from '../../indicators/draw/table';
import * as edits from '../../indicators/edits';
import { rowExtras } from '../../indicators/legend-row';
import { indicatorsOf, type IndicatorManager, type TablePlace } from '../../indicators/manager';
import type { TableObject } from '../../net/types';
import { panels } from '../../panels/registry';
import { writeText } from '../../ui/clipboard';
import { saveFile } from '../../ui/download';
import { toast } from '../../ui/toast';
import { registerOutputMenus } from './menus';
import './messages';
import type { TileHandle } from './tiles/handle';
import './tiles/messages';
import { gridOf, textsOf, toCsv, toTabs, type Sort } from './model';
import { picked, type OutputView } from './source';

/** A table in the panel */
export interface TableHandle {
  /** As it stands there, in the order the user has put it in */
  texts(): string[][];
  sort: Sort | null;
  setSort(s: Sort | null): void;
}

export interface OutputArg {
  view?: OutputView;
  to?: TablePlace;
  /** Key of one table; missing: all of the script */
  table?: string;
  /** Those of the panel instead */
  shown?: TableHandle[];
  /** A column of a tile */
  col?: number;
  text?: string;
  /** Element whose text is to be marked */
  el?: Element;
  sort?: Sort | null;
  line?: number;
}

interface On {
  c: ChartController;
  m: IndicatorManager;
  key: string;
  arg: Partial<OutputArg> & ChartArg;
}

function on(raw: unknown): On | null {
  const c = chartOf(raw);
  const m = indicatorsOf(c);
  const arg = argOf<OutputArg>(raw);
  const key = arg.ids?.[0] ?? m?.selection ?? '';
  return c && m?.get(key) ? { c, m, key, arg } : null;
}

const about = (id: string, icon: string | undefined, run: (o: On) => unknown, more: { when?(o: On): boolean; title?: string } = {}): Command => ({
  id,
  title: more.title ?? id,
  icon,
  category: 'indicator',
  hidden: true,
  when: (raw) => {
    const o = on(raw);
    return o !== null && (more.when?.(o) ?? true);
  },
  run: async (raw) => {
    const o = on(raw);
    if (o) await run(o);
  },
});

const tablesOf = ({ m, key, arg }: On): TableObject[] => seenTables(m.raw(key)?.tables).filter((x) => !arg.table || tableKey(x) === arg.table);
const hasTables = (o: On): boolean => Boolean(o.arg.shown) || tablesOf(o).length > 0;
const textsFor = (o: On): string[][][] => (o.arg.shown ? o.arg.shown.map((x) => x.texts()) : tablesOf(o).map((x) => textsOf(gridOf(x))));

async function copy(text: string): Promise<void> {
  await writeText(text);
  toast({ title: t('output.copied'), timeout: 2000 });
}

const tileOf = (raw: unknown): TileHandle | undefined => argOf<OutputArg>(raw).shown?.[0] as TileHandle | undefined;

export function openOutput(c: ChartController, key: string, view?: OutputView): void {
  picked.set(c.id, key, view);
  panels.open('output');
}

const list: Command[] = [
  about('output.open', 'table', ({ c, key, arg }) => openOutput(c, key, arg.view)),
  about(
    'output.place',
    undefined,
    ({ c, m, key, arg: { to = 'chart' } }) => {
      edits.setTables(m, key, to);
      if (to === 'below') openOutput(c, key, 'table');
    },
    { title: 'output.tables', when: ({ m, key }) => Boolean(m.raw(key)?.tables?.length) },
  ),
  about('output.copy', 'copy', (o) => copy(textsFor(o).map(toTabs).join('\n\n')), { when: hasTables }),
  about(
    'output.export',
    'download',
    (o) => {
      const name = `${o.m.title(o.key)} ${shortSymbol(o.c.symbol)} ${o.c.tf}.csv`;
      saveFile(name, new Blob([toCsv(textsFor(o))], { type: 'text/csv;charset=utf-8' }));
      toast({ title: t('output.exported', { name }), timeout: 2500 });
    },
    { when: hasTables },
  ),
  about('output.source', 'code', ({ m, key, arg }) => commands.start('pine.open', { id: m.get(key)?.id || undefined, name: m.title(key), source: m.source(key), line: arg.line }), { title: 'ind.source' }),
  { id: 'output.copyCell', title: 'output.copyCell', category: 'indicator', icon: 'copy', hidden: true, run: (raw) => copy(argOf<OutputArg>(raw).text ?? '') },
  {
    id: 'output.copyMarked',
    title: 'output.copyMarked',
    category: 'indicator',
    icon: 'copy',
    hidden: true,
    run: (raw) => copy(argOf<OutputArg>(raw).text ?? ''),
  },
  {
    id: 'output.mark',
    title: 'output.mark',
    category: 'indicator',
    hidden: true,
    run: (raw) => {
      const { el } = argOf<OutputArg>(raw);
      if (el) document.getSelection()?.selectAllChildren(el);
    },
  },
  {
    id: 'output.sort',
    title: 'output.sort.none',
    category: 'indicator',
    hidden: true,
    checked: (raw) => {
      const { shown, sort } = argOf<OutputArg>(raw);
      const now = shown?.[0]?.sort ?? null;
      return now?.col === sort?.col && now?.dir === sort?.dir;
    },
    run: (raw) => {
      const { shown, sort } = argOf<OutputArg>(raw);
      shown?.[0]?.setSort(sort ?? null);
    },
  },
  {
    id: 'output.tile.column',
    title: 'output.tiles.columns',
    category: 'indicator',
    hidden: true,
    checked: (raw) => tileOf(raw)?.columns?.().find((x) => x.col === argOf<OutputArg>(raw).col)?.shown ?? false,
    run: (raw) => tileOf(raw)?.toggleColumn?.(argOf<OutputArg>(raw).col ?? -1),
  },
  { id: 'output.tile.reset', title: 'output.tiles.reset', category: 'indicator', icon: 'maximize', hidden: true, run: (raw) => tileOf(raw)?.reset?.() },
];

/** What scripts write: their tables below the chart, and their logs. The panel is in app/features.ts. */
export function registerOutput(): () => void {
  const button = {
    values: () => [],
    actions: (r: { logs?: unknown[]; tiles?: unknown[] }, inst: { tables?: string }) => (inst.tables || r.tiles?.length || r.logs?.length ? [{ id: 'output', icon: 'list', tip: 'output.open', command: 'output.open' }] : []),
  };
  rowExtras.push(button);
  const off = [commands.register(list), registerOutputMenus(), () => void rowExtras.splice(rowExtras.indexOf(button), 1)];
  return () => off.reverse().forEach((f) => f());
}
