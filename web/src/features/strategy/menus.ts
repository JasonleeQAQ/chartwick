import type { ChartController } from '../../chart/controller';
import { commands } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { indicatorsOf } from '../../indicators/manager';
import { isUserScript } from '../../indicators/catalog';
import { isPlain } from '../../panels/alerts/draft';
import { replay } from '../replay/service';
import { HIDEABLE, TRADE_COLUMNS } from './columns';
import { RANGE_IDS } from './range';
import { tester } from './service';
import { tradeAt } from './trades';
import type { StrategyOrder } from './types';
import { view, type ViewFlag } from './view';

const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });
/** Starts a replay at a bar, or moves the one that is on to it. */
const replayFrom = (chart: ChartController | null | undefined, time: number): ContextEntry | false =>
  chart ? cmd('replay.fromHere', { chart, time }, { label: replay.has(chart) ? 'replay.jumpHere' : 'strategy.replay' }) : false;
const toggles = (flags: ViewFlag[]): ContextEntry[] => flags.map((flag) => cmd('strategy.toggle', { flag }, { label: `strategy.show.${flag}` }));
const MARKS: ViewFlag[] = ['marks', 'names', 'quantities', 'lines'];

/** What there is to do with a strategy, from its name in the tester. */
function strategyMenu(x: MenuContext): MenuSection[] {
  const c = x.chart;
  const m = indicatorsOf(c);
  const key = x.ids?.[0] ?? '';
  const inst = m?.get(key);
  if (!c || !m || !inst) return [];
  const a = { chart: c, ids: [key] };
  const others = tester.strategies(c).filter((s) => s.key !== key);
  // Only an alert editor that knows a strategy's fills can do anything with it.
  const alerts = commands.get('alert.settings') !== undefined && inst.id !== '' && isPlain(inst);
  return [
    { id: 'alert', order: 10, items: [alerts && cmd('alert.create', { chart: c, indicator: { key } }, { label: 'strategy.alert' })] },
    {
      id: 'settings',
      order: 20,
      items: [cmd('strategy.settings', a), cmd('strategy.showProperties', a), cmd('strategy.optimize', a), { label: 'strategy.range', icon: 'calendar', submenu: RANGE_IDS.map((range) => cmd('strategy.range', { range }, { label: `strategy.range.${range}` })) }],
    },
    { id: 'export', order: 30, items: [cmd('strategy.exportWorkbook', a), cmd('strategy.export', a), cmd('strategy.exportTrades', a)] },
    {
      id: 'strategies',
      order: 40,
      items: [cmd('strategy.add', { chart: c }), others.length > 0 && { label: 'strategy.select', icon: 'strategy', submenu: others.map((s) => cmd('strategy.select', { chart: c, ids: [s.key] }, { label: s.title })) }],
    },
    { id: 'marks', order: 50, items: [{ label: 'strategy.show', icon: 'eye', submenu: toggles(MARKS) }] },
    { id: 'source', order: 80, items: [cmd('indicator.source', a, { label: isUserScript(inst.id) ? 'ind.edit' : 'ind.source' })] },
    { id: 'remove', order: 90, items: [cmd('indicator.remove', a, { danger: true })] },
  ];
}

/** In the menus of the indicator itself: its line on the chart and its row in the legend. */
function onChart(x: MenuContext): MenuSection[] {
  const key = x.ids?.[0] ?? '';
  if (!x.chart || !indicatorsOf(x.chart)?.result(key)?.strategy) return [];
  const a = { chart: x.chart, ids: [key] };
  return [{ id: 'strategy', order: 20, items: [cmd('strategy.open', a), cmd('strategy.showProperties', a), { label: 'strategy.show', icon: 'eye', submenu: toggles(MARKS) }] }];
}

function markMenu(x: MenuContext): MenuSection[] {
  const { order } = (x.data ?? {}) as { order?: StrategyOrder };
  const a = { chart: x.chart, ids: x.ids };
  return [
    { id: 'view', order: 10, items: [cmd('strategy.toTrade', { ...a, order }), cmd('strategy.open', a)] },
    { id: 'copy', order: 40, items: [cmd('strategy.order.copy', { ...a, order })] },
    { id: 'replay', order: 50, items: [order && replayFrom(x.chart, order.t)] },
    { id: 'marks', order: 60, items: toggles(MARKS) },
    { id: 'settings', order: 100, items: [cmd('strategy.settings', a), cmd('strategy.showProperties', a)] },
  ];
}

function tradeMenu(x: MenuContext): MenuSection[] {
  const d = tester.detail;
  const s = tester.subject();
  if (!d || !s) return [];
  const a = { ids: x.ids };
  const trade = tradeAt(d.trades, Number(x.ids?.[0]));
  return [
    { id: 'view', order: 10, items: [cmd('strategy.trade.locate', a), replayFrom(s.c, trade.entryT)] },
    { id: 'copy', order: 40, items: [cmd('strategy.trade.copy', a), cmd('strategy.trades.copy'), cmd('strategy.exportTrades')] },
  ];
}

function headerMenu(x: MenuContext): MenuSection[] {
  const column = TRADE_COLUMNS.find((c) => c.id === x.ids?.[0]);
  const title = column ? t(`strategy.col.${column.id}`) : '';
  return [
    {
      id: 'sort',
      order: 10,
      items:
        column && column.sortable !== false
          ? (['asc', 'desc'] as const).map((dir) => cmd('strategy.sort', { column: column.id, dir }, { label: `strategy.sort.${dir}`, vars: { column: title }, icon: dir === 'asc' ? 'arrow-up' : 'arrow-down' }))
          : [],
    },
    {
      id: 'columns',
      order: 20,
      items: [
        column && HIDEABLE.includes(column.id) && cmd('strategy.column', { column: column.id }, { label: 'strategy.columns.hide', vars: { column: title }, icon: 'eye-off', checked: undefined }),
        { label: 'strategy.columns', icon: 'table', submenu: [...HIDEABLE.map((id) => cmd('strategy.column', { column: id }, { label: `strategy.col.${id}`, keepOpen: true })), 'separator', cmd('strategy.columns.all')] },
      ],
    },
  ];
}

function chartMenu(x: MenuContext): MenuSection[] {
  const { equity, image } = (x.data ?? {}) as { equity?: boolean; image?: () => HTMLCanvasElement };
  const v = view.get();
  const flags: ViewFlag[] = ['hold', 'drawdown', 'excursions', ...(v.axis === 'time' ? (['swings'] as const) : [])];
  const both = (key: 'unit' | 'axis', values: string[]): ContextEntry[] => values.map((value) => cmd('strategy.view', { key, value }, { label: `strategy.${key}.${value}` }));
  return [
    { id: 'curves', order: 10, items: equity ? toggles(flags) : [] },
    { id: 'unit', order: 20, items: equity ? both('unit', ['money', 'percent']) : [] },
    { id: 'axis', order: 30, items: equity ? both('axis', ['time', 'trade']) : [] },
    { id: 'image', order: 40, items: [cmd('strategy.image.copy', { image }), cmd('strategy.image.save', { image })] },
    { id: 'export', order: 50, items: [cmd('strategy.exportWorkbook'), cmd('strategy.export'), cmd('strategy.exportTrades')] },
  ];
}

export function registerStrategyMenus(): () => void {
  const off = [
    contextMenus.register('strategy', strategyMenu),
    contextMenus.register('strategy.none', (x) => [
      { id: 'strategies', order: 10, items: [cmd('strategy.add', { chart: x.chart }), cmd('panel.pine')] },
      { id: 'panel', order: 60, items: [cmd('panel.tall'), cmd('panel.tester', undefined, { label: 'panel.close', icon: 'x', checked: undefined })] },
    ]),
    contextMenus.register(['indicator', 'legend.indicator'], onChart),
    contextMenus.register('strategy.mark', markMenu),
    contextMenus.register('strategy.trade', tradeMenu),
    contextMenus.register('strategy.header', headerMenu),
    contextMenus.register('strategy.chart', chartMenu),
    contextMenus.register('strategy.trial', (x) => [
      { id: 'apply', order: 10, items: [cmd('strategy.trial.apply', { ids: x.ids })] },
      { id: 'copy', order: 40, items: [cmd('strategy.trial.copy', { ids: x.ids }), cmd('strategy.trials.export')] },
    ]),
    contextMenus.register('panel.tab', (x) => {
      if (x.ids?.[0] !== 'tester') return [];
      const there = tester.subject() !== null;
      return [
        { id: 'strategy', order: 20, items: there ? [cmd('strategy.settings'), cmd('strategy.showProperties')] : [] },
        { id: 'export', order: 30, items: there ? [cmd('strategy.exportWorkbook'), cmd('strategy.export'), cmd('strategy.exportTrades')] : [] },
        { id: 'add', order: 40, items: [cmd('strategy.add')] },
      ];
    }),
  ];
  return () => off.forEach((f) => f());
}
