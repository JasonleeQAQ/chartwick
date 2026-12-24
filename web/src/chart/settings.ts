import { deepDiff, deepMerge } from '../core/equal';
import type { DateStyle, Zone } from '../core/time';
import type { LineStyleName, OptionSpec, SelectChoice } from '../ui/options';
import './messages';
import './nav/messages';
import { zoneChoices } from './zones';

/** Colours may be '' = as the theme has them. */
export const CROSSHAIR_LINES = ['both', 'horz', 'vert'] as const;
export type CrosshairLines = (typeof CROSSHAIR_LINES)[number];

export interface ChartSettings {
  symbol: {
    body: boolean;
    up: string;
    down: string;
    border: boolean;
    borderUp: string;
    borderDown: string;
    wick: boolean;
    wickUp: string;
    wickDown: string;
    /** Colour by the previous close instead of the bar's own open */
    prevClose: boolean;
    /** -1: as the instrument has it */
    /** Decimals; -1 as the symbol has it, -32 in 1/32 */
    precision: number;
    /** 'local' (browser), 'exchange', 'UTC' or an IANA name */
    timezone: Zone | 'exchange';
  };
  volume: { visible: boolean; up: string; down: string; height: number };
  status: {
    logo: boolean;
    title: boolean;
    titleMode: 'name' | 'symbol' | 'both';
    ohlc: boolean;
    change: boolean;
    volume: boolean;
    indicators: boolean;
    indicatorInputs: boolean;
    indicatorValues: boolean;
    background: boolean;
    opacity: number;
    /** Whose prices they are, after the exchange */
    source: boolean;
    /** Values that do not fit go on in the next line */
    wrap: boolean;
    /** Dot that tells whether the market is open */
    market: boolean;
    /** Colour prices and change by direction */
    changeColor: boolean;
    dayChange: boolean;
    /** List of indicators folded into one line */
    folded: boolean;
    /** Card with the values beside the cursor */
    tooltip: boolean;
  };
  scales: {
    side: 'right' | 'left';
    lastPrice: boolean;
    priceLine: boolean;
    /** Ticker beside the label of the last price */
    symbolName: boolean;
    countdown: boolean;
    prevCloseLabel: boolean;
    prevCloseLine: boolean;
    highLowLabel: boolean;
    highLowLine: boolean;
    averageLabel: boolean;
    averageLine: boolean;
    /** Price outside regular hours */
    extLabel: boolean;
    extLine: boolean;
    /** Best bid and ask, of coins */
    bidAskLabel: boolean;
    bidAskLine: boolean;
    /** Button at the crosshair, next to the price scale */
    plus: boolean;
    indicatorValues: boolean;
    indicatorNames: boolean;
    alignLabels: boolean;
    scalePriceOnly: boolean;
    date: DateStyle;
    hour12: boolean;
    weekday: boolean;
    rightOffset: number;
    /** Another interval shows the same time instead of the newest bars */
    keepTime: boolean;
    /** Label above the price scale */
    currency: 'always' | 'hover' | 'hidden';
  };
  canvas: {
    background: 'solid' | 'gradient';
    color: string;
    color2: string;
    vertGrid: boolean;
    vertColor: string;
    vertStyle: LineStyleName;
    horzGrid: boolean;
    horzColor: string;
    horzStyle: LineStyleName;
    crosshair: 'normal' | 'magnet' | 'hidden';
    /** Which of its two lines are drawn, each with its label at the axis */
    crosshairLines: CrosshairLines;
    crosshairColor: string;
    crosshairWidth: number;
    crosshairStyle: LineStyleName;
    textColor: string;
    fontSize: number;
    lineColor: string;
    separator: string;
    watermark: boolean;
    watermarkColor: string;
    watermarkText: 'both' | 'symbol' | 'name';
    marginTop: number;
    marginBottom: number;
    cursor: 'cross' | 'dot' | 'arrow' | 'demo' | 'magic';
    navButtons: 'always' | 'hover' | 'hidden';
    paneButtons: 'always' | 'hover' | 'hidden';
  };
  trading: {
    alertLines: boolean;
    alertLabels: boolean;
    alertColor: string;
    /** Leave paused alerts out */
    alertActive: boolean;
    orders: boolean;
    positions: boolean;
    executions: boolean;
    /** Where on their lines the labels of orders and positions stand */
    align: 'left' | 'center' | 'right';
    /** The button that turns a position round */
    reverse: boolean;
  };
  events: {
    sessionBreaks: boolean;
    sessionColor: string;
    sessionStyle: LineStyleName;
    /** Tint of the bars outside regular hours */
    sessionShade: boolean;
    preColor: string;
    postColor: string;
    /** Switch for all marks on the time axis */
    marks: boolean;
    earningsLine: boolean;
    dividends: boolean;
    splits: boolean;
    /** Days a continuous contract went over to another month */
    rolls: boolean;
    earnings: boolean;
    /** Releases of figures about the economy of the symbol's country */
    economic: boolean;
    /** Headlines about the symbol */
    news: boolean;
  };
}

export type SettingsPatch = { [K in keyof ChartSettings]?: Partial<ChartSettings[K]> };

export const DEFAULT_SETTINGS: ChartSettings = {
  symbol: {
    body: true,
    up: '#089981',
    down: '#f23645',
    border: false,
    borderUp: '#089981',
    borderDown: '#f23645',
    wick: true,
    wickUp: '#089981',
    wickDown: '#f23645',
    prevClose: false,
    precision: -1,
    timezone: 'local',
  },
  volume: {
    visible: true,
    up: 'rgba(8, 153, 129, 0.35)',
    down: 'rgba(242, 54, 69, 0.35)',
    height: 18,
  },
  status: {
    logo: true,
    title: true,
    titleMode: 'symbol',
    ohlc: true,
    change: true,
    volume: true,
    indicators: true,
    indicatorInputs: true,
    indicatorValues: true,
    background: true,
    opacity: 60,
    source: false,
    wrap: true,
    market: true,
    changeColor: true,
    dayChange: false,
    folded: false,
    tooltip: false,
  },
  scales: {
    side: 'right',
    lastPrice: true,
    priceLine: true,
    symbolName: false,
    countdown: true,
    prevCloseLabel: false,
    prevCloseLine: false,
    highLowLabel: false,
    highLowLine: false,
    averageLabel: false,
    averageLine: false,
    extLabel: true,
    extLine: false,
    bidAskLabel: false,
    bidAskLine: false,
    plus: true,
    indicatorValues: true,
    indicatorNames: false,
    alignLabels: true,
    scalePriceOnly: false,
    date: 'iso',
    hour12: false,
    weekday: false,
    rightOffset: 10,
    keepTime: true,
    currency: 'hover',
  },
  canvas: {
    background: 'solid',
    color: '',
    color2: '',
    vertGrid: true,
    vertColor: '',
    vertStyle: 'solid',
    horzGrid: true,
    horzColor: '',
    horzStyle: 'solid',
    crosshair: 'normal',
    crosshairLines: 'both',
    crosshairColor: '',
    crosshairWidth: 1,
    crosshairStyle: 'dashed',
    textColor: '',
    fontSize: 12,
    lineColor: '',
    separator: '',
    watermark: false,
    watermarkColor: '',
    watermarkText: 'both',
    marginTop: 8,
    marginBottom: 10,
    cursor: 'cross',
    navButtons: 'hover',
    paneButtons: 'hover',
  },
  trading: { alertLines: true, alertLabels: true, alertColor: '#f59e0b', alertActive: false, orders: true, positions: true, executions: true, align: 'right', reverse: true },
  events: {
    sessionBreaks: false,
    sessionColor: '#2962ff',
    sessionStyle: 'dashed',
    sessionShade: true,
    preColor: 'rgba(251, 140, 0, 0.07)',
    postColor: 'rgba(41, 98, 255, 0.07)',
    marks: true,
    earningsLine: false,
    dividends: true,
    splits: true,
    rolls: true,
    earnings: true,
    economic: false,
    news: false,
  },
};

export const fullSettings = (patch: unknown): ChartSettings => deepMerge(DEFAULT_SETTINGS, patch);

/** What has to be stored: the parts that differ from the defaults. */
export const settingsPatch = (s: ChartSettings): SettingsPatch | undefined =>
  deepDiff(DEFAULT_SETTINGS, s) as SettingsPatch | undefined;

const SHOW: SelectChoice[] = [
  { value: 'always', label: 'nav.always' },
  { value: 'hover', label: 'nav.hover' },
  { value: 'hidden', label: 'nav.never' },
];

const nums = (list: number[]): SelectChoice[] => list.map((n) => ({ value: n, label: n.toFixed(n) }));

/**
 * The settings dialog's tabs. Features add their own options to a tab with
 * `addChartOptions`; an option is listed only when something obeys it.
 */
const tabs: Array<{ id: string; title: string; specs: OptionSpec[] }> = [
  {
    id: 'symbol',
    title: 'set.tab.symbol',
    specs: [
      { kind: 'bool', key: 'symbol.prevClose', label: 'set.prevClose', group: 'set.candles' },
      { kind: 'bool', key: 'symbol.body', label: 'set.body' },
      { kind: 'color', key: 'symbol.up', label: 'set.up', inline: true },
      { kind: 'color', key: 'symbol.down', label: 'set.down', inline: true },
      { kind: 'bool', key: 'symbol.border', label: 'set.border' },
      { kind: 'color', key: 'symbol.borderUp', label: 'set.up', inline: true },
      { kind: 'color', key: 'symbol.borderDown', label: 'set.down', inline: true },
      { kind: 'bool', key: 'symbol.wick', label: 'set.wick' },
      { kind: 'color', key: 'symbol.wickUp', label: 'set.up', inline: true },
      { kind: 'color', key: 'symbol.wickDown', label: 'set.down', inline: true },
      { kind: 'bool', key: 'volume.visible', label: 'set.volume', group: 'set.volume' },
      { kind: 'color', key: 'volume.up', label: 'set.up', inline: true },
      { kind: 'color', key: 'volume.down', label: 'set.down', inline: true },
      { kind: 'int', key: 'volume.height', label: 'set.volumeHeight', min: 5, max: 60, unit: '%' },
      {
        kind: 'select',
        key: 'symbol.precision',
        label: 'set.precision',
        group: 'set.data',
        choices: () => [{ value: -1, label: 'set.auto' }, ...nums([0, 1, 2, 3, 4, 5, 6, 8]), ...[2, 4, 8, 16, 32, 64, 128].map((n) => ({ value: -n, label: `1/${n}` }))],
      },
      { kind: 'select', key: 'symbol.timezone', label: 'set.zone', choices: zoneChoices },
    ],
  },
  {
    id: 'status',
    title: 'set.tab.status',
    specs: [
      { kind: 'bool', key: 'status.logo', label: 'set.logo', group: 'set.symbol' },
      { kind: 'bool', key: 'status.title', label: 'set.title' },
      {
        kind: 'select',
        key: 'status.titleMode',
        label: 'set.titleMode',
        inline: true,
        choices: [
          { value: 'symbol', label: 'set.title.symbol' },
          { value: 'name', label: 'set.title.name' },
          { value: 'both', label: 'set.title.both' },
        ],
      },
      { kind: 'bool', key: 'status.source', label: 'set.source' },
      { kind: 'bool', key: 'status.market', label: 'set.market' },
      { kind: 'bool', key: 'status.ohlc', label: 'set.ohlc' },
      { kind: 'bool', key: 'status.change', label: 'set.change' },
      { kind: 'bool', key: 'status.changeColor', label: 'set.changeColor' },
      { kind: 'bool', key: 'status.dayChange', label: 'set.dayChange' },
      { kind: 'bool', key: 'status.volume', label: 'set.volume' },
      { kind: 'bool', key: 'status.indicators', label: 'set.indicatorTitles', group: 'set.indicators' },
      { kind: 'bool', key: 'status.indicatorInputs', label: 'set.indicatorInputs' },
      { kind: 'bool', key: 'status.indicatorValues', label: 'set.indicatorValues' },
      { kind: 'bool', key: 'status.wrap', label: 'set.wrap', group: 'set.look' },
      { kind: 'bool', key: 'status.background', label: 'set.background' },
      { kind: 'range', key: 'status.opacity', label: 'ui.opacity', min: 0, max: 100, inline: true },
      { kind: 'bool', key: 'status.tooltip', label: 'read.tooltip', group: 'set.more' },
    ],
  },
  {
    id: 'scales',
    title: 'set.tab.scales',
    specs: [
      {
        kind: 'select',
        key: 'scales.side',
        label: 'set.side',
        choices: [
          { value: 'right', label: 'set.right' },
          { value: 'left', label: 'set.left' },
        ],
      },
      { kind: 'bool', key: 'scales.scalePriceOnly', label: 'set.scalePriceOnly' },
      { kind: 'bool', key: 'scales.plus', label: 'set.plus' },
      { kind: 'select', key: 'scales.currency', label: 'set.currency', choices: SHOW },
      { kind: 'bool', key: 'scales.lastPrice', label: 'set.lastPrice', group: 'menu.labels' },
      { kind: 'bool', key: 'scales.symbolName', label: 'set.symbolName' },
      { kind: 'bool', key: 'scales.countdown', label: 'set.countdown' },
      { kind: 'bool', key: 'scales.prevCloseLabel', label: 'set.prevCloseMark' },
      { kind: 'bool', key: 'scales.extLabel', label: 'set.ext' },
      { kind: 'bool', key: 'scales.bidAskLabel', label: 'set.bidAsk', tooltip: 'set.bidAsk.tip' },
      { kind: 'bool', key: 'scales.highLowLabel', label: 'set.highLow' },
      { kind: 'bool', key: 'scales.averageLabel', label: 'set.average' },
      { kind: 'bool', key: 'scales.indicatorValues', label: 'set.indicatorLabels' },
      { kind: 'bool', key: 'scales.indicatorNames', label: 'set.indicatorNames' },
      { kind: 'bool', key: 'scales.alignLabels', label: 'set.alignLabels' },
      { kind: 'bool', key: 'scales.priceLine', label: 'set.priceLine', group: 'menu.lines' },
      { kind: 'bool', key: 'scales.prevCloseLine', label: 'set.prevCloseMark' },
      { kind: 'bool', key: 'scales.extLine', label: 'set.ext' },
      { kind: 'bool', key: 'scales.bidAskLine', label: 'set.bidAsk', tooltip: 'set.bidAsk.tip' },
      { kind: 'bool', key: 'scales.highLowLine', label: 'set.highLow' },
      { kind: 'bool', key: 'scales.averageLine', label: 'set.average' },
      {
        kind: 'select',
        key: 'scales.date',
        label: 'set.dateFormat',
        group: 'set.timeScale',
        choices: [
          { value: 'iso', label: '2026-01-31' },
          { value: 'dmy', label: '31/01/2026' },
          { value: 'mdy', label: '01/31/2026' },
          { value: 'long', label: 'set.date.long' },
        ],
      },
      { kind: 'bool', key: 'scales.hour12', label: 'set.hour12' },
      { kind: 'bool', key: 'scales.weekday', label: 'set.weekday' },
      { kind: 'bool', key: 'scales.keepTime', label: 'nav.keepTime' },
      { kind: 'int', key: 'scales.rightOffset', label: 'set.rightOffset', min: 0, max: 200, unit: 'set.bars' },
    ],
  },
  {
    id: 'canvas',
    title: 'set.tab.canvas',
    specs: [
      {
        kind: 'select',
        key: 'canvas.background',
        label: 'set.background',
        group: 'set.look',
        choices: [
          { value: 'solid', label: 'set.solid' },
          { value: 'gradient', label: 'set.gradient' },
        ],
      },
      { kind: 'color', key: 'canvas.color', label: 'ui.color', inline: true, allowEmpty: true },
      {
        kind: 'color',
        key: 'canvas.color2',
        label: 'set.color2',
        inline: true,
        allowEmpty: true,
        when: (v) => (v.canvas as ChartSettings['canvas']).background === 'gradient',
      },
      { kind: 'bool', key: 'canvas.vertGrid', label: 'set.vertGrid' },
      { kind: 'color', key: 'canvas.vertColor', label: 'ui.color', inline: true, allowEmpty: true },
      { kind: 'lineStyle', key: 'canvas.vertStyle', label: 'set.style', inline: true },
      { kind: 'bool', key: 'canvas.horzGrid', label: 'set.horzGrid' },
      { kind: 'color', key: 'canvas.horzColor', label: 'ui.color', inline: true, allowEmpty: true },
      { kind: 'lineStyle', key: 'canvas.horzStyle', label: 'set.style', inline: true },
      {
        kind: 'select',
        key: 'canvas.crosshair',
        label: 'set.crosshair',
        choices: [
          { value: 'normal', label: 'set.crosshair.normal' },
          { value: 'magnet', label: 'set.crosshair.magnet' },
          { value: 'hidden', label: 'set.crosshair.hidden' },
        ],
      },
      { kind: 'color', key: 'canvas.crosshairColor', label: 'ui.color', inline: true, allowEmpty: true },
      { kind: 'lineWidth', key: 'canvas.crosshairWidth', label: 'set.width', inline: true },
      { kind: 'lineStyle', key: 'canvas.crosshairStyle', label: 'set.style', inline: true },
      { kind: 'select', key: 'canvas.crosshairLines', label: 'set.crosshairLines', choices: CROSSHAIR_LINES.map((k) => ({ value: k, label: `set.crosshairLines.${k}` })) },
      {
        kind: 'select',
        key: 'canvas.cursor',
        label: 'nav.cursor',
        choices: ['cross', 'dot', 'arrow', 'demo', 'magic'].map((k) => ({ value: k, label: `nav.cursor.${k}` })),
      },
      { kind: 'fontSize', key: 'canvas.fontSize', label: 'set.text', group: 'set.scales' },
      { kind: 'color', key: 'canvas.textColor', label: 'ui.color', inline: true, allowEmpty: true },
      { kind: 'color', key: 'canvas.lineColor', label: 'set.scaleLines', allowEmpty: true },
      { kind: 'color', key: 'canvas.separator', label: 'set.separator', allowEmpty: true },
      { kind: 'bool', key: 'canvas.watermark', label: 'set.watermark', group: 'set.more' },
      { kind: 'color', key: 'canvas.watermarkColor', label: 'ui.color', inline: true, allowEmpty: true },
      {
        kind: 'select',
        key: 'canvas.watermarkText',
        label: 'set.watermarkText',
        inline: true,
        choices: ['both', 'symbol', 'name'].map((k) => ({ value: k, label: `set.watermarkText.${k}` })),
      },
      { kind: 'select', key: 'canvas.navButtons', label: 'nav.buttons', choices: SHOW },
      { kind: 'select', key: 'canvas.paneButtons', label: 'nav.paneButtons', choices: SHOW },
      { kind: 'int', key: 'canvas.marginTop', label: 'set.marginTop', min: 0, max: 45, unit: '%' },
      { kind: 'int', key: 'canvas.marginBottom', label: 'set.marginBottom', min: 0, max: 45, unit: '%' },
    ],
  },
  { id: 'trading', title: 'set.tab.trading', specs: [] },
  {
    id: 'events',
    title: 'set.tab.events',
    specs: [
      { kind: 'bool', key: 'events.sessionBreaks', label: 'set.sessionBreaks' },
      { kind: 'color', key: 'events.sessionColor', label: 'ui.color', inline: true },
      { kind: 'lineStyle', key: 'events.sessionStyle', label: 'set.style', inline: true },
      { kind: 'bool', key: 'events.sessionShade', label: 'set.sessionShade' },
      { kind: 'color', key: 'events.preColor', label: 'label.pre', opacity: true, inline: true },
      { kind: 'color', key: 'events.postColor', label: 'label.post', opacity: true, inline: true },
    ],
  },
];

export const chartSettingsTabs = (): ReadonlyArray<{ id: string; title: string; specs: OptionSpec[] }> =>
  tabs.filter((x) => x.specs.length > 0);

/** Switches of the user, not of one chart, that stand among its settings as `shared.<name>`. */
export const sharedOptions = new Map<string, { dflt: boolean; get(): boolean; set(on: boolean): void }>();

/** Lists a feature's options in the chart settings dialog (`tab`: symbol, status, scales, canvas, trading, events). */
export function addChartOptions(tab: string, specs: OptionSpec[], title?: string): void {
  const known = tabs.find((x) => x.id === tab);
  const keys = new Set(specs.map((s) => s.key));
  if (known) known.specs = [...known.specs.filter((s) => !keys.has(s.key)), ...specs];
  else tabs.push({ id: tab, title: title ?? tab, specs });
}
