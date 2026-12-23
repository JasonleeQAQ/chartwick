import type { ChartController } from '../../chart/controller';
import { copyText } from '../../chart/commands';
import { argOf, chartOf, charts, type ChartArg } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { indicatorsOf } from '../../indicators/manager';
import { panels } from '../../panels/registry';
import { saveFile } from '../../ui/download';
import { toast } from '../../ui/toast';
import { HIDEABLE } from './columns';
import { reportCsv, reportSheets, tradeHead, tradeLine, tradesCsv } from './csv';
import { keepDefaultProps } from './defaults';
import { orderLines, orderName } from './marks';
import type { TestRange } from './range';
import { tester, type Subject } from './service';
import { tradeAt, tradeCount, type Trade } from './trades';
import type { StrategyOrder } from './types';
import { view, type StrategyView, type ViewFlag } from './view';

interface StrategyArg {
  flag: ViewFlag;
  key: keyof StrategyView;
  value: unknown;
  range: TestRange['id'];
  image(): HTMLCanvasElement;
  order: StrategyOrder;
  column: string;
  dir: 'asc' | 'desc';
}
type Arg = Partial<StrategyArg> & ChartArg;
const read = (raw: unknown): Arg => argOf<StrategyArg>(raw);

/** The strategy a command is about: the one named, or the tester's. */
function subjectOf(raw: unknown): Subject | null {
  const { ids } = read(raw);
  const c = chartOf(raw);
  const key = ids?.[0];
  if (c && key && indicatorsOf(c)?.result(key)?.strategy) return { c, key };
  return ids ? null : tester.subject();
}

const about = (id: string, title: string, icon: string | undefined, run: (s: Subject, raw: unknown) => unknown, more: Partial<Command> = {}): Command => ({
  id,
  title,
  icon,
  category: 'indicator',
  when: (raw) => subjectOf(raw) !== null,
  ...more,
  run: async (raw) => {
    const s = subjectOf(raw);
    if (s) await run(s, raw);
  },
});

/** Opens the tester with this strategy, on a tab if one is named. */
export function openTester(s: Subject | null, tab?: string): void {
  if (s) {
    const now = tester.subject();
    if (now?.c !== s.c || now.key !== s.key) tester.select(s.c, s.key);
  }
  if (tab) tester.openTab(tab);
  if (panels.current('bottom') !== 'tester') panels.open('tester');
}

/** The report of a strategy as soon as it is there; null when it does not come. */
function reportOf(s: Subject): Promise<NonNullable<typeof tester.detail> | null> {
  openTester(s);
  if (tester.detail && !tester.loading) return Promise.resolve(tester.detail);
  return new Promise((resolve) => {
    const off = tester.events.on('changed', () => {
      if (tester.loading || (!tester.detail && !tester.error)) return;
      off();
      resolve(tester.detail);
    });
  });
}

const fileName = (s: Subject, what: string, end: string): string => `${tester.title(s)} ${shortSymbol(s.c.symbol)} ${s.c.tf} ${what} ${new Date().toISOString().slice(0, 10)}.${end}`;

const tradeOf = (raw: unknown): Trade | null => {
  const d = tester.detail;
  const i = Number(read(raw).ids?.[0]);
  return d && i >= 0 && i < tradeCount(d.trades) ? tradeAt(d.trades, i) : null;
};
const aboutTrade = (id: string, title: string, icon: string, run: (x: Trade, s: Subject) => unknown): Command => ({
  id,
  title,
  icon,
  category: 'indicator',
  hidden: true,
  when: (raw) => tradeOf(raw) !== null,
  run: async (raw) => {
    const x = tradeOf(raw);
    const s = tester.subject();
    if (x && s) await run(x, s);
  },
});

/** From an arrow on the chart to its trade in the list. */
async function toTrade(s: Subject, order: StrategyOrder | undefined): Promise<void> {
  if (!order) return openTester(s, 'trades');
  tester.openTab('trades');
  const d = await reportOf(s);
  if (!d) return;
  const time = order.closes?.[0]?.t ?? order.t;
  const price = order.closes?.[0]?.price ?? order.price;
  const near = (v: number | null): boolean => v !== null && Math.abs(v - price) <= Math.abs(price) * 1e-8;
  const i = d.trades.entryT.findIndex((at, k) => at === time && near(d.trades.entry[k]));
  if (i < 0) toast({ title: t('strategy.trade.gone'), timeout: 3000 });
  else tester.pick(s, tradeAt(d.trades, i));
}

export function keepAsDefault(s: Subject): void {
  const inst = indicatorsOf(s.c)?.get(s.key);
  if (!inst?.id) return;
  keepDefaultProps(inst.id, inst.strategy);
  toast({ title: t(inst.strategy ? 'strategy.props.kept' : 'strategy.props.keptNone', { name: tester.title(s) }), timeout: 3000 });
}

const pngOf = (c: HTMLCanvasElement): Promise<Blob> => new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('no image'))), 'image/png'));

export const list: Command[] = [
  about('strategy.open', 'strategy.open', 'strategy', (s) => openTester(s)),
  about('strategy.showProperties', 'strategy.properties', 'settings', (s) => openTester(s, 'properties')),
  about('strategy.settings', 'strategy.settings', 'settings', (s) => commands.run('indicator.settings', { chart: s.c, ids: [s.key] })),
  about('strategy.optimize', 'strategy.optimize', 'table', (s) => openTester(s, 'optimize')),
  about('strategy.keepDefault', 'strategy.props.keep', 'save', keepAsDefault, { hidden: true }),
  about('strategy.refresh', 'strategy.refresh', 'refresh', (s) => {
    openTester(s);
    tester.again();
  }),
  about('strategy.export', 'strategy.export', 'download', async (s) => {
    const d = await reportOf(s);
    if (d) saveFile(fileName(s, t('strategy.file.report'), 'csv'), new Blob([reportCsv(d)], { type: 'text/csv;charset=utf-8' }));
  }),
  about('strategy.exportWorkbook', 'strategy.exportWorkbook', 'download', async (s) => {
    const d = await reportOf(s);
    if (!d) return;
    const { toXlsx, XLSX_TYPE } = await import('../../core/xlsx');
    saveFile(fileName(s, t('strategy.file.report'), 'xlsx'), new Blob([toXlsx(reportSheets(d))], { type: XLSX_TYPE }));
  }),
  about('strategy.exportTrades', 'strategy.exportTrades', 'table', async (s) => {
    const d = await reportOf(s);
    if (d) saveFile(fileName(s, t('strategy.file.trades'), 'csv'), new Blob([tradesCsv(d)], { type: 'text/csv;charset=utf-8' }));
  }),
  {
    id: 'strategy.add',
    title: 'strategy.add',
    category: 'indicator',
    icon: 'plus',
    when: () => charts.active() !== null,
    run: async (raw) => {
      const c = chartOf(raw);
      if (c) (await import('../../indicators/picker')).openIndicatorPicker(c, { query: 'strategies' });
    },
  },
  {
    id: 'strategy.select',
    title: 'strategy.select',
    category: 'indicator',
    hidden: true,
    when: (raw) => subjectOf(raw) !== null,
    checked: (raw) => {
      const [a, b] = [subjectOf(raw), tester.subject()];
      return a !== null && a.c === b?.c && a.key === b.key;
    },
    run: (raw) => {
      const s = subjectOf(raw);
      if (s) openTester(s);
    },
  },
  {
    id: 'strategy.range',
    title: 'strategy.range',
    category: 'indicator',
    hidden: true,
    when: () => tester.subject() !== null,
    checked: (raw) => tester.range().id === read(raw).range,
    run: (raw) => tester.setRange({ id: read(raw).range ?? 'chart' }),
  },
  {
    id: 'strategy.toggle',
    title: 'strategy.show',
    category: 'indicator',
    hidden: true,
    checked: (raw) => view.get()[read(raw).flag ?? 'marks'],
    run: (raw) => view.toggle(read(raw).flag ?? 'marks'),
  },
  {
    id: 'strategy.view',
    title: 'strategy.show',
    category: 'indicator',
    hidden: true,
    checked: (raw) => {
      const { key, value } = read(raw);
      return key !== undefined && view.get()[key] === value;
    },
    run: (raw) => {
      const { key, value } = read(raw);
      if (key) view.set(key, value as never);
    },
  },
  {
    id: 'strategy.image.copy',
    title: 'strategy.image.copy',
    category: 'indicator',
    icon: 'copy',
    hidden: true,
    when: (raw) => read(raw).image !== undefined,
    run: async (raw) => {
      const { image } = read(raw);
      if (!image) return;
      try {
        // The promise goes in directly: Safari only allows the write inside the user's gesture.
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngOf(image()) })]);
        toast({ title: t('strategy.image.copied'), timeout: 2000 });
      } catch (err) {
        toast({ title: t('common.failed', { error: (err as Error).message }), kind: 'error' });
      }
    },
  },
  {
    id: 'strategy.image.save',
    title: 'strategy.image.save',
    category: 'indicator',
    icon: 'download',
    hidden: true,
    when: (raw) => read(raw).image !== undefined && tester.subject() !== null,
    run: async (raw) => {
      const { image } = read(raw);
      const s = tester.subject();
      if (image && s) saveFile(fileName(s, t('strategy.file.chart'), 'png'), await pngOf(image()));
    },
  },
  aboutTrade('strategy.trade.locate', 'strategy.trade.locate', 'crosshair', (x, s) => tester.locate(s, x)),
  aboutTrade('strategy.trade.copy', 'strategy.trade.copy', 'copy', (x) => copyText(tradeLine(x))),
  {
    id: 'strategy.trades.copy',
    title: 'strategy.trades.copy',
    category: 'indicator',
    icon: 'copy',
    hidden: true,
    when: () => (tester.detail ? tradeCount(tester.detail.trades) > 0 : false),
    run: async () => {
      const d = tester.detail;
      if (!d) return;
      const n = tradeCount(d.trades);
      await copyText([tradeHead(d), ...Array.from({ length: n }, (_, i) => tradeLine(tradeAt(d.trades, i)))].join('\n'));
    },
  },
  {
    id: 'strategy.sort',
    title: 'strategy.sort',
    category: 'indicator',
    hidden: true,
    run: async (raw) => {
      const { column, dir } = read(raw);
      const { tradesTab } = await import('./panel');
      if (column && dir) tradesTab?.sort({ column, dir });
    },
  },
  {
    id: 'strategy.column',
    title: 'strategy.columns',
    category: 'indicator',
    hidden: true,
    checked: (raw) => !view.get().hiddenColumns.includes(read(raw).column ?? ''),
    run: (raw) => {
      const { column } = read(raw);
      if (!column || !HIDEABLE.includes(column)) return;
      const now = view.get().hiddenColumns;
      view.set('hiddenColumns', now.includes(column) ? now.filter((c) => c !== column) : [...now, column]);
    },
  },
  {
    id: 'strategy.columns.all',
    title: 'strategy.columns.all',
    category: 'indicator',
    hidden: true,
    when: () => view.get().hiddenColumns.length > 0,
    run: () => view.set('hiddenColumns', []),
  },
  about('strategy.toTrade', 'strategy.toTrade', 'list', (s, raw) => toTrade(s, orderOf(raw)), { hidden: true }),
  {
    id: 'strategy.order.copy',
    title: 'strategy.order.copy',
    category: 'indicator',
    icon: 'copy',
    hidden: true,
    when: (raw) => orderOf(raw) !== undefined,
    run: async (raw) => {
      const o = orderOf(raw);
      const c = chartOf(raw) as ChartController;
      if (o) await copyText([`${orderName(o)} · ${c.symbol}`, ...orderLines(o, (sec) => c.formatTime(sec)).map(([k, v]) => `${k}: ${v}`)].join('\n'));
    },
  },
  {
    id: 'strategy.trial.apply',
    title: 'strategy.optimize.applyRow',
    category: 'indicator',
    icon: 'check',
    hidden: true,
    when: () => tester.subject() !== null,
    run: async (raw) => {
      const s = tester.subject();
      const key = read(raw).ids?.[0];
      if (s && key) (await import('./optimizer')).applyTrial(s, key);
    },
  },
  {
    id: 'strategy.trial.copy',
    title: 'strategy.trade.copy',
    category: 'indicator',
    icon: 'copy',
    hidden: true,
    run: async (raw) => copyText((await import('./optimizer')).trialText(read(raw).ids?.[0] ?? '')),
  },
  {
    id: 'strategy.trials.export',
    title: 'strategy.optimize.export',
    category: 'indicator',
    icon: 'download',
    hidden: true,
    when: () => tester.subject() !== null,
    run: async () => {
      const m = await import('./optimizer');
      const runs = m.optimizerRuns();
      const s = tester.subject();
      if (runs && s) saveFile(fileName(s, t('strategy.file.runs'), 'csv'), new Blob([m.runsCsv(runs)], { type: 'text/csv;charset=utf-8' }));
    },
  },
];

/** From the menu on an arrow the order is in `order`; from a double click it is in the hit's data. */
const orderOf = (raw: unknown): StrategyOrder | undefined => read(raw).order ?? (raw as { data?: { order?: StrategyOrder } } | undefined)?.data?.order;
