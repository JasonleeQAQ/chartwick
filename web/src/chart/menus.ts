import { commands } from '../core/commands';
import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../core/contextmenu';
import { formatVolume } from '../core/format';
import { t } from '../core/i18n';
import './menu-messages';
import { isIntraday } from '../core/time';
import { marksMenu } from './events/commands';
import { monthsMenu, sessionLabel } from './futures';
import { CURSORS } from './nav/cursor';
import { BARS, BARS_TOUCH, GENERAL, GENERAL_TOUCH, PANE, PRICE_AXIS, PRICE_AXIS_TOUCH, shaped } from './menu-shape';
import { charts } from './host';
import { MAIN } from './panes';
import { CROSSHAIR_LINES } from './settings';
import { isTouch } from '../ui/dom';
import { zoneChoices } from './zones';
import { templates } from './templates';
import { chartTypes } from './types/menu';

/** Shares of the pane, in percent */
const VOLUME_HEIGHTS = [10, 15, 20, 30, 40, 50];

const chartArg = (x: MenuContext, more: object = {}): object => ({ chart: x.chart, pane: x.pane, ...more });

const cmd = (command: string, arg: unknown, look: Partial<ContextEntry> = {}): ContextEntry =>
  ({ command, arg, ...look }) as ContextEntry;

const typeMenu = (x: MenuContext): ContextEntry => {
  const items: Array<ContextEntry | 'separator'> = [];
  let group = -1;
  for (const d of chartTypes()) {
    if (group >= 0 && d.group !== group) items.push('separator');
    group = d.group;
    items.push(cmd(`chart.type.${d.id}`, chartArg(x)));
  }
  if (commands.enabled('chart.typeOptions', chartArg(x))) items.push('separator', cmd('chart.typeOptions', chartArg(x)));
  return { label: 'menu.chartType', icon: 'type-candles', submenu: items };
};

/** Price units per bar at the present zoom */
const ratioText = (x: MenuContext): string | undefined => {
  const now = x.chart?.scales.ratio();
  return now ? String(Number(now.toPrecision(3))) : undefined;
};

/** On an axis `data.scale` names the one of the two that was clicked. */
const scaleMenu = (x: MenuContext): Array<ContextEntry | 'separator'> => {
  const scale = x.target === 'chart.priceAxis' ? (x.data as { scale?: string } | undefined)?.scale : undefined;
  const a = chartArg(x, scale ? { pane: scale } : {});
  return [
    ...['auto', 'lockRatio', 'ratio', 'priceOnly', 'invert'].map((k) => cmd(`chart.scale.${k}`, a, k === 'ratio' ? { hint: ratioText(x) } : {})),
    'separator',
    ...['normal', 'percent', 'indexed', 'log'].map((k) => cmd(`chart.scale.${k}`, a)),
    'separator',
    ...(['left', 'right'] as const)
      .filter((side) => x.chart?.settings.get().scales.side !== side)
      .map((side) => cmd(`chart.scale.${side}`, a)),
    ...(x.chart?.scales.several() ? (['left', 'right'] as const).map((side) => cmd('scale.merge', { ...a, side }, { label: `scale.merge.${side}` })) : []),
  ];
};

/** Exchanges of coins show their order book to everybody; those of stocks sell it. */
const bidAsk = (x: MenuContext): string[] => (x.chart?.info?.kind === 'crypto' && !x.chart.replay ? ['bidAsk'] : []);

const labelMenu = (x: MenuContext): ContextEntry => ({
  label: 'menu.labels',
  submenu: [...((x.pane ?? MAIN) === MAIN ? ['lastPrice', 'symbolName', 'countdown', 'prevClose', 'ext', ...bidAsk(x), 'highLow', 'average'] : []), 'indicatorNames', 'indicatorValues', 'align'].map((k) => cmd(`chart.label.${k}`, chartArg(x))),
});

const lineMenu = (x: MenuContext): ContextEntry => ({
  label: 'menu.lines',
  submenu: ['lastPrice', 'prevClose', 'ext', ...bidAsk(x), 'highLow', 'average', 'alerts'].map((k) => cmd(`chart.line.${k}`, chartArg(x))),
});

const templateMenu = (x: MenuContext): ContextEntry => ({
  label: 'menu.template',
  icon: 'template',
  submenu: [
    ...templates.list().map((d) => cmd('chart.template.apply', chartArg(x, { id: d.id }), { label: d.data.name })),
    'separator',
    cmd('chart.template.defaults', chartArg(x)),
    cmd('chart.template.save', chartArg(x)),
    ...(commands.enabled('chart.template.toAll') ? [cmd('chart.template.toAll', chartArg(x))] : []),
    'separator',
    {
      label: 'tpl.delete',
      submenu: templates.list().map((d) => cmd('chart.template.delete', { id: d.id }, { label: d.data.name })),
    },
  ],
});

const showMenu = (x: MenuContext): ContextEntry => ({
  label: 'menu.show',
  icon: 'eye',
  submenu: [
    ...['chart.volume', 'chart.sessionBreaks', 'chart.sessionShade', 'chart.watermark'].map((id) => cmd(id, chartArg(x))),
    'separator',
    ...['chart.grid.vertical', 'chart.grid.horizontal'].map((id) => cmd(id, chartArg(x))),
    'separator',
    cmd('chart.line.alerts', chartArg(x)),
    cmd('chart.line.lastPrice', chartArg(x)),
    'separator',
    ...[crosshairMenu(x), sessionMenu(x), monthsMenu(x), marksMenu(x)].filter((i) => i !== null),
  ],
});

const imageMenu = (x: MenuContext): ContextEntry => ({
  label: 'menu.image',
  icon: 'camera',
  submenu: [
    ...['screenshot.save', 'screenshot.copy', 'screenshot.link', 'screenshot.open', 'print'].map((k) => cmd(`chart.${k}`, chartArg(x))),
    'separator',
    ...['chart.table', 'chart.csv'].map((id) => cmd(id, chartArg(x))),
  ],
});

const crosshairMenu = (x: MenuContext): ContextEntry => ({
  label: 'menu.crosshair',
  icon: 'crosshair',
  submenu: (['normal', 'magnet', 'hidden'] as const).map((mode) =>
    cmd('chart.crosshair', chartArg(x, { mode }), { label: `set.crosshair.${mode}` }),
  ).concat(
    CROSSHAIR_LINES.map((lines) => cmd('chart.crosshair.lines', chartArg(x, { lines }), { label: `set.crosshairLines.${lines}` })),
    CURSORS.map((kind) => cmd('chart.cursor', chartArg(x, { kind }), { label: `nav.cursor.${kind}` })),
    cmd('chart.tooltip', chartArg(x)),
  ),
});

/** Keeps the vertical line at the bar under the pointer. */
const lockLine = (x: MenuContext): ContextEntry | null => {
  const c = x.chart;
  if (!c || (c.lockedTime === null && x.time === undefined)) return null;
  // The line stands on a bar, the same one the crosshair shows, not between two.
  const near = x.time === undefined ? null : c.time.timeToLogical(x.time);
  const time = near === null ? x.time : (c.data.bars[Math.min(Math.max(Math.round(near), 0), c.data.length - 1)]?.srcFrom ?? x.time);
  const look = c.lockedTime === null ? { label: 'cmd.lockCrosshair', vars: { time: c.formatTime(time as number) } } : { label: 'cmd.unlockCrosshair' };
  return cmd('chart.crosshair.lock', chartArg(x, { time }), look);
};

/** Regular or extended hours; only where the source has both and the interval shows them. */
const sessionMenu = (x: MenuContext): ContextEntry | null => {
  const list = x.chart?.info?.sessions ?? [];
  if (!x.chart || list.length < 2 || !isIntraday(x.chart.tf)) return null;
  return {
    label: 'cmd.session',
    icon: 'clock',
    submenu: list.map((session) => cmd('chart.session', chartArg(x, { session }), { label: sessionLabel(x.chart?.info, session) })),
  };
};

const adjItem = (x: MenuContext): ContextEntry | null =>
  when(x.chart?.info?.dividends, cmd('chart.adj', chartArg(x))) ?? when(x.chart?.info?.rolls, cmd('chart.backAdjust', chartArg(x)));

const when = <T>(on: boolean | undefined, item: T): T | null => (on ? item : null);

const copyPrice = (x: MenuContext): ContextEntry | null =>
  x.price === undefined || !x.chart
    ? null
    : cmd('price.copy', chartArg(x, { price: x.price }), {
        label: 'menu.copyPrice',
        vars: { price: x.chart.formatPrice(x.price) },
      });

const settings = (x: MenuContext, tab: string, label = 'menu.settings'): MenuSection => ({
  id: 'settings',
  order: 100,
  items: [cmd('chart.settings', chartArg(x, { tab }), { label })],
});

const paneItems = (x: MenuContext): ContextEntry[] => {
  const a = chartArg(x);
  const c = x.chart;
  const collapsed = c?.panes.isCollapsed(x.pane ?? MAIN);
  const big = c?.panes.maximisedPane;
  return [
    cmd('pane.up', a),
    cmd('pane.down', a),
    cmd('pane.collapse', a, { label: collapsed ? 'cmd.pane.expand' : 'cmd.pane.collapse', icon: collapsed ? 'expand' : 'collapse', checked: undefined }),
    cmd('pane.maximise', a, { label: big ? 'cmd.pane.restore' : 'cmd.pane.maximise', icon: big ? 'minimize' : 'maximize', checked: undefined }),
    cmd('pane.resetHeights', a),
  ];
};

/**
 * Sections shared by the chart's menus. Orders: 10 view, 20 price, 30 alert and trade,
 * 40 clipboard, 50 objects, 60 look, 70 pane, 90 removal, 100 settings. Later features
 * put their items into these sections by id.
 */
export function registerChartMenus(): () => void {
  const off = [
    contextMenus.shape('chart.empty', (l) => shaped(isTouch() ? GENERAL_TOUCH : GENERAL, l)),
    contextMenus.shape('chart.pane', (l) => shaped(PANE, l)),
    contextMenus.shape('chart.priceAxis', (l) => shaped(isTouch() ? PRICE_AXIS_TOUCH : PRICE_AXIS, l)),
    ...(['chart.series', 'legend.symbol'] as const).map((target) => contextMenus.shape(target, (l) => shaped(isTouch() ? BARS_TOUCH : BARS, l))),
    contextMenus.register('chart.empty', (x) => [
      {
        id: 'view',
        order: 10,
        items: [
          when(x.chart?.moved, cmd('chart.reset', chartArg(x))),
          cmd('chart.goTo', chartArg(x)),
          ...(['undo', 'redo'] as const).map((k) => {
            const step = charts.host?.undo[k === 'undo' ? 'last' : 'next'];
            return when(step !== undefined, cmd(`edit.${k}`, chartArg(x), step?.label ? { label: 'cmd.step', vars: { name: t(`cmd.${k}`), what: step.label } } : {}));
          }),
        ],
      },
      { id: 'price', order: 20, items: [copyPrice(x), lockLine(x)] },
      { id: 'look', order: 60, items: [typeMenu(x), showMenu(x), templateMenu(x), imageMenu(x)] },
      settings(x, 'canvas'),
    ]),
    contextMenus.register(['chart.series', 'legend.symbol'], (x) => [
      {
        id: 'symbol',
        order: 10,
        items: [
          cmd('symbol.search', { chart: x.chart }, { label: 'menu.changeSymbol' }),
          cmd('chart.interval', { chart: x.chart }, { label: 'menu.changeInterval' }),
          cmd('symbol.info', chartArg(x)),
        ],
      },
      { id: 'price', order: 20, items: [copyPrice(x), cmd('symbol.copy', chartArg(x))] },
      {
        id: 'look',
        order: 60,
        items: [
          typeMenu(x),
          {
            label: 'menu.order',
            icon: 'layers',
            submenu: ['front', 'back', 'forward', 'backward'].map((dir) => cmd('chart.series.order', chartArg(x, { dir }), { label: `ind.order.${dir}` })),
          },
          { label: 'menu.scale', icon: 'scale', submenu: scaleMenu(x) },
          { label: 'menu.pane', icon: 'panes', submenu: ['up', 'down'].map((d) => cmd(`pane.${d}`, { chart: x.chart, pane: MAIN })) },
          {
            label: 'menu.priceLine',
            submenu: [cmd('chart.line.lastPrice', chartArg(x)), cmd('chart.label.lastPrice', chartArg(x))],
          },
          x.target === 'legend.symbol' && {
            label: 'menu.statusLine',
            submenu: ['logo', 'title', 'source', 'market', 'ohlc', 'change', 'changeColor', 'dayChange', 'volume', 'wrap', 'indicators', 'indicatorInputs', 'indicatorValues', 'folded'].map((k) =>
              cmd(`chart.status.${k}`, chartArg(x), { keepOpen: true }),
            ),
          },
          cmd('chart.series.hide', chartArg(x), x.chart?.mainSeries().options().visible ? { checked: false } : { label: 'cmd.showSeries', icon: 'eye' }),
        ],
      },
      settings(x, x.target === 'legend.symbol' ? 'status' : 'symbol'),
    ]),
    contextMenus.register('chart.priceAxis', (x) => {
      const all = scaleMenu(x);
      const main = (x.pane ?? MAIN) === MAIN;
      const cut = (n: number): number => all.reduce<number[]>((s, i, k) => (i === 'separator' ? [...s, k] : s), [])[n];
      const part = (from: number, to: number): ContextEntry[] => all.slice(from, to).filter((i) => i !== 'separator');
      return [
        { id: 'view', order: 5, items: [when(x.chart?.scalesMoved, cmd('chart.resetPrice', chartArg(x)))] },
        { id: 'scale', order: 10, items: part(0, cut(0)) },
        { id: 'mode', order: 15, items: part(cut(0), cut(1)) },
        { id: 'price', order: 20, items: [copyPrice(x)] },
        { id: 'look', order: 60, items: [...part(cut(1), all.length), labelMenu(x), main && lineMenu(x), cmd('chart.plus', chartArg(x)), ...(main ? [sessionMenu(x), monthsMenu(x), adjItem(x)] : [])] },
        settings(x, 'scales', 'menu.moreSettings'),
      ];
    }),
    contextMenus.register('chart.timeAxis', (x) => [
      { id: 'view', order: 10, items: [cmd('chart.resetTime', chartArg(x)), cmd('chart.latest', chartArg(x)), cmd('chart.goTo', chartArg(x))] },
      {
        id: 'look',
        order: 60,
        items: [
          {
            label: 'menu.zone',
            icon: 'globe',
            submenu: zoneChoices().map((z) => cmd('chart.zone', chartArg(x, { zone: z.value }), { label: z.label })),
          },
          cmd('chart.sessionBreaks', chartArg(x)),
          cmd('chart.sessionShade', chartArg(x)),
          sessionMenu(x),
          monthsMenu(x),
          adjItem(x),
          lockLine(x),
        ],
      },
      settings(x, 'scales', 'menu.moreSettings'),
    ]),
    contextMenus.register('chart.pane', (x) => [
      { id: 'view', order: 10, items: [when(x.chart?.moved, cmd('chart.reset', chartArg(x)))] },
      { id: 'price', order: 20, items: [copyPrice(x), lockLine(x)] },
      { id: 'look', order: 60, items: [{ label: 'menu.scale', icon: 'scale', submenu: scaleMenu(x) }] },
      { id: 'pane', order: 70, items: paneItems(x) },
      settings(x, 'canvas'),
    ]),
    contextMenus.register('volume', (x) => [
      { id: 'value', order: 10, items: [cmd('chart.volume.copy', chartArg(x, x.data as object), { vars: { volume: formatVolume((x.data as { volume: number }).volume) } })] },
      {
        id: 'look',
        order: 60,
        items: [
          { label: 'set.volumeHeight', submenu: VOLUME_HEIGHTS.map((height) => cmd('chart.volume.height', chartArg(x, { height }), { label: `${height} %` })) },
          cmd('indicator.add', { chart: x.chart, id: 'lib:volume', name: 'Volume' }, { label: 'menu.volumePane', icon: 'panes' }),
          cmd('chart.volume', chartArg(x), { label: 'menu.volumeHide', icon: 'eye-off', checked: undefined }),
        ],
      },
      { id: 'settings', order: 100, items: [cmd('chart.settings', chartArg(x, { tab: 'symbol', key: 'volume.visible' }), { label: 'menu.settings' })] },
    ]),
    contextMenus.register('chart.plus', (x) => [
      { id: 'price', order: 20, items: [copyPrice(x)] },
      // Opened with Ctrl+Alt there may be none.
      { id: 'settings', order: 100, items: [x.chart?.settings.get().scales.plus && cmd('chart.plus', chartArg(x), { label: 'menu.hidePlus', icon: 'eye-off', checked: false })] },
    ]),
    contextMenus.register('legend.indicator', (x) =>
      x.pane !== MAIN ? [{ id: 'pane', order: 70, items: [{ label: 'menu.pane', icon: 'panes', submenu: paneItems(x) }] }] : [],
    ),
  ];
  return () => off.forEach((f) => f());
}
