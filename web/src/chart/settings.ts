import { deepDiff, deepMerge } from '../core/equal';
import type { DateStyle, Zone } from '../core/time';
import type { LineStyleName } from '../ui/options';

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
    /** Lines of orders and positions are on pictures of the chart too */
    pictures: boolean;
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
    /** Empty: that of the mark */
    earningsLineColor: string;
    earningsLineStyle: LineStyleName;
    economicLine: boolean;
    economicLineColor: string;
    economicLineStyle: LineStyleName;
    /** Only figures that are still to come */
    economicNext: boolean;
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
  trading: { alertLines: true, alertLabels: true, alertColor: '#f59e0b', alertActive: false, orders: true, positions: true, executions: true, align: 'right', reverse: true, pictures: true },
  events: {
    sessionBreaks: false,
    sessionColor: '#2962ff',
    sessionStyle: 'dashed',
    sessionShade: true,
    preColor: 'rgba(251, 140, 0, 0.07)',
    postColor: 'rgba(41, 98, 255, 0.07)',
    marks: true,
    earningsLine: false,
    earningsLineColor: '',
    earningsLineStyle: 'dashed',
    economicLine: false,
    economicLineColor: '',
    economicLineStyle: 'dashed',
    economicNext: false,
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

/** Least and most of the numbers. The form (settings-tabs.ts) and the check of what is stored (vet.ts) both go by it. */
export const SETTING_RANGES = {
  'volume.height': { min: 5, max: 60 },
  'status.opacity': { min: 0, max: 100 },
  'scales.rightOffset': { min: 0, max: 200 },
  'canvas.marginTop': { min: 0, max: 45 },
  'canvas.marginBottom': { min: 0, max: 45 },
  'canvas.fontSize': { min: 0, max: 100 },
  'canvas.crosshairWidth': { min: 0, max: 100 },
} as const;

const SHOW = ['always', 'hover', 'hidden'] as const;

/** What the settings with a choice may be, in the order of the form. The time zone is checked by its name. */
export const SETTING_CHOICES = {
  'symbol.precision': [-1, 0, 1, 2, 3, 4, 5, 6, 8, -2, -4, -8, -16, -32, -64, -128],
  'status.titleMode': ['symbol', 'name', 'both'],
  'scales.side': ['right', 'left'],
  'scales.currency': SHOW,
  'scales.date': ['iso', 'dmy', 'mdy', 'long'],
  'canvas.background': ['solid', 'gradient'],
  'canvas.crosshair': ['normal', 'magnet', 'hidden'],
  'canvas.crosshairLines': CROSSHAIR_LINES,
  'canvas.cursor': ['cross', 'dot', 'arrow', 'demo', 'magic'],
  'canvas.watermarkText': ['both', 'symbol', 'name'],
  'canvas.navButtons': SHOW,
  'canvas.paneButtons': SHOW,
  'trading.align': ['left', 'center', 'right'],
} as const;
