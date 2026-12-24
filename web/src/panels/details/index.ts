import { argOf, chartOf, charts } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuProvider } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { indicatorsOf } from '../../indicators/manager';
import { writeText } from '../../ui/clipboard';
import { toast } from '../../ui/toast';
import { panels } from '../registry';
import { addToMenu } from '../watchlist/menus';
import { watchView } from '../watchlist/view';
import type { BlockMenu, Item, Plot } from './block';
import { below, detailsBelow } from './below';
import { book } from './book';
import './messages';
import { webPage } from './news';
import { blocks, segmentsOffer, sheets } from './offer';
import { BLOCKS, detailSettings, moved, type BlockId, type Sheet } from './settings';
import './segment-messages';
import './statement-messages';
import { tableCommands, tableItems } from './tables';

interface DetailArg {
  symbol: string;
  block: BlockId;
  /** The block whose place it takes */
  to: BlockId;
  /** Which page of the financials */
  sheet: Sheet;
  text: string;
  date: string;
  url: string;
  plot: Plot;
}
const read = (raw: unknown) => argOf<DetailArg>(raw);

const copy = async (raw: unknown): Promise<void> => {
  const { text } = read(raw);
  if (!text) return;
  await writeText(text);
  toast({ title: t('det.copied'), timeout: 1500 });
};
/** Noon in New York: inside the day in every zone west of Tokyo */
const secondsOf = (date: string): number => Date.parse(`${date}T17:00:00Z`) / 1000;

const isOwnOrder = (): boolean => detailSettings.get().order.join() !== BLOCKS.join();

const list: Command[] = [
  ...tableCommands,
  { id: 'details.copy', title: 'det.copy', category: 'panel', icon: 'copy', hidden: true, run: copy },
  { id: 'details.copyBlock', title: 'det.copyBlock', category: 'panel', icon: 'copy', hidden: true, run: copy },
  {
    id: 'details.openLink',
    title: 'det.openLink',
    category: 'panel',
    icon: 'external',
    hidden: true,
    run: (raw) => {
      const url = webPage(read(raw).url);
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    },
  },
  { id: 'details.copyLink', title: 'det.copyLink', category: 'panel', icon: 'link', hidden: true, run: copy },
  {
    id: 'details.goTo',
    title: 'det.goTo',
    category: 'panel',
    icon: 'calendar',
    hidden: true,
    when: (raw) => read(raw).date !== undefined && charts.active()?.symbol === read(raw).symbol,
    run: async (raw) => {
      const { date } = read(raw);
      if (date) await charts.active()?.goTo(secondsOf(date));
    },
  },
  {
    id: 'details.enlarge',
    title: 'det.enlarge',
    category: 'panel',
    icon: 'maximize',
    hidden: true,
    run: async (raw) => {
      const { symbol, block, sheet } = read(raw);
      if (sheet) detailSettings.set({ sheet });
      if (symbol && block) (await import('./large')).openLarge(symbol, block);
    },
  },
  {
    id: 'details.plot',
    title: 'det.plot',
    category: 'panel',
    icon: 'indicators',
    hidden: true,
    // The figures are of the company, so they belong on a chart of it.
    when: (raw) => read(raw).plot !== undefined && charts.active()?.symbol === read(raw).symbol,
    run: (raw) => {
      const { plot } = read(raw);
      const chart = charts.active();
      const count = (): number => indicatorsOf(chart)?.list().length ?? 0;
      const before = count();
      if (!plot) return;
      commands.run('indicator.add', { chart, id: plot.id, inputs: plot.inputs });
      // There is a most of them, which it says itself.
      if (count() > before) toast({ title: t('det.plotted', { name: plot.name }), timeout: 2500 });
    },
  },
  {
    id: 'indicator.financials',
    title: 'det.addFinancial',
    category: 'indicator',
    icon: 'indicators',
    when: (raw) => chartOf(raw)?.symbol.startsWith('US:') === true,
    run: (raw) => commands.run('indicator.add', { chart: chartOf(raw), category: 'Financials' }),
  },
  {
    id: 'details.refresh',
    title: 'det.refresh',
    category: 'panel',
    icon: 'refresh',
    hidden: true,
    run: (raw) => book.forget(read(raw).symbol ?? charts.active()?.symbol ?? ''),
  },
  {
    id: 'details.toggle',
    title: 'det.blocks',
    category: 'panel',
    hidden: true,
    checked: (raw) => !detailSettings.get().hidden.includes(read(raw).block as BlockId),
    run: (raw) => {
      const { block } = read(raw);
      if (!block) return;
      const { hidden } = detailSettings.get();
      detailSettings.set({ hidden: hidden.includes(block) ? hidden.filter((b) => b !== block) : [...hidden, block] });
    },
  },
  {
    id: 'details.hide',
    title: 'det.hide',
    category: 'panel',
    icon: 'eye-off',
    hidden: true,
    run: (raw) => {
      const { block } = read(raw);
      const { hidden } = detailSettings.get();
      if (block && !hidden.includes(block)) detailSettings.set({ hidden: [...hidden, block] });
    },
  },
  {
    id: 'details.move',
    title: 'det.up',
    category: 'panel',
    hidden: true,
    when: (raw) => read(raw).to !== undefined,
    run: (raw) => {
      const { block, to } = read(raw);
      if (block && to) detailSettings.set({ order: moved(detailSettings.get().order, block, to) });
    },
  },
  { id: 'details.order.reset', title: 'det.order.reset', category: 'panel', icon: 'list', hidden: true, when: isOwnOrder, run: () => detailSettings.set({ order: [...BLOCKS] }) },
  {
    id: 'details.below',
    title: 'det.below',
    category: 'panel',
    icon: 'info',
    checked: () => below.on,
    run: () => {
      below.toggle();
      if (below.on) panels.open('watchlist');
    },
  },
];

/** Scripts of the library that show on the chart what a block tells */
const ON_CHART: Partial<Record<BlockMenu['block'], string>> = { performance: 'performance', rating: 'technical_ratings', seasons: 'seasonality' };
const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });
const plotLook = (p: Plot): object => ({ label: 'det.plot', vars: { name: p.name } });
const textOf = (it: Item): string => `${it.label}\t${it.value}`;

const menu: MenuProvider = (x) => {
  const d = x.data as BlockMenu;
  const { item, symbol, block, large = false } = d;
  // Behind the large view nobody would see the chart move.
  const mine = !large && charts.active()?.symbol === symbol;
  const script = ON_CHART[block];
  const all = d.all();
  const plots = (item?.plots ?? []).map((plot) => cmd('details.plot', { symbol, plot }, plotLook(plot)));
  return [
    {
      id: 'value',
      order: 10,
      items: [
        ...(item?.first ?? []),
        item?.url !== undefined && cmd('details.openLink', { url: item.url }),
        item?.url !== undefined && cmd('details.copyLink', { text: item.url }),
        item && cmd('details.copy', { text: item.value }, block === 'news' ? { label: 'det.copyTitle' } : {}),
        ...tableItems(item?.table),
        item?.filing && cmd('details.openLink', { url: item.filing.url }, { label: 'sg.filing', vars: { form: item.filing.form, date: item.filing.filed } }),
        item?.filing && cmd('details.copyLink', { text: item.filing.url }),
        !item?.table && all.length > 1 && cmd('details.copyBlock', { text: all.map(textOf).join('\n') }),
        item?.price !== undefined && cmd('alert.create', { symbol, price: item.price }, { label: 'det.alert', vars: { price: item.value } }),
        item?.date !== undefined && mine && cmd('details.goTo', { symbol, date: item.date }, { vars: { date: item.date } }),
        !large && item?.tf !== undefined && cmd('chart.interval', { tf: item.tf }, { label: 'det.interval', vars: { tf: item.tf } }),
        plots.length > 1 ? charts.active()?.symbol === symbol && { label: 'det.plots', icon: 'indicators', submenu: plots } : plots[0],
        script !== undefined && mine && cmd('indicator.add', { id: `lib:${script}` }, { label: 'det.indicator', variant: true }),
      ],
    },
    { id: 'open', order: 20, items: [cmd('symbol.openTab', { symbol }), cmd('symbol.info', { symbol }), addToMenu([symbol]), cmd('symbol.copy', { symbol })] },
    {
      id: 'view',
      order: 60,
      items: [
        !large && block !== 'price' && cmd('details.enlarge', { symbol, block }),
        cmd('details.refresh', { symbol }),
        !large && { label: 'det.blocks', icon: 'eye', submenu: blocks().map((b) => cmd('details.toggle', { block: b }, { label: `det.${b}`, keepOpen: true })) },
        d.above !== undefined && cmd('details.move', { block, to: d.above }, { icon: 'arrow-up' }),
        d.below !== undefined && block !== 'price' && cmd('details.move', { block, to: d.below }, { label: 'det.down', icon: 'arrow-down' }),
        !large && isOwnOrder() && cmd('details.order.reset'),
        !large && block !== 'price' && cmd('details.hide', { block }),
        !large && cmd('details.below', undefined, { toggle: true }),
      ],
    },
  ];
};

/** The same of a coin; figures of its network only until they are known not to be there */
const coinMenu = (symbol: string): ContextEntry => ({
  label: 'det.coinMetrics',
  icon: 'info',
  submenu: (['coin', 'chain', 'performance', 'rating', 'seasons', 'risk'] as const)
    .filter((block) => block !== 'chain' || book.known('chain', symbol)?.data !== null)
    .map((block) => cmd('details.enlarge', { symbol, block }, { label: `det.${block}`, icon: undefined })),
});

/** All that is known of a stock beside its price, one step from the chart */
export const metricsMenu = (symbol: string): ContextEntry | false =>
  symbol.startsWith('US:') && {
    label: 'det.metrics',
    icon: 'info',
    submenu: [
      ...sheets().map((sheet) => cmd('details.enlarge', { symbol, block: 'financials', sheet }, { label: `det.by.${sheet}`, icon: undefined })),
      'separator',
      ...(['earnings', 'dividends', 'facts', 'performance', 'rating', 'seasons', 'risk', 'profile'] as const).map((block) => cmd('details.enlarge', { symbol, block }, { label: `det.${block}`, icon: undefined })),
    ],
  };

export function registerDetails(): () => void {
  void segmentsOffer.ask();
  const off = [
    commands.register(list),
    contextMenus.register('details.block', menu),
    contextMenus.register(['chart.series', 'legend.symbol'], (x) => {
      const symbol = x.chart?.symbol ?? '';
      return [{ id: 'objects', order: 50, items: [symbol.startsWith('US:') && cmd('indicator.financials', { chart: x.chart }), x.chart?.info?.kind === 'crypto' ? coinMenu(symbol) : metricsMenu(symbol)] }];
    }),
    contextMenus.register('watchlist.header', (x) => [{ id: 'view', order: 50, items: [!(x.data as { lists?: boolean } | undefined)?.lists && cmd('details.below', undefined, { toggle: true })] }]),
    watchView.each(detailsBelow),
  ];
  return () => off.reverse().forEach((f) => f());
}
