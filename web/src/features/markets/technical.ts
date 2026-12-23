/** Columns the server works out of daily bars. They are asked for by name (`cols`) and come in `tech`. */

/** Kinds these numbers add to those of `model.ts` */
export type TechnicalKind = 'rating' | 'signed' | 'span' | 'days' | 'candles';

export const TECHNICAL = {
  rating: 'rating',
  ratingAvg: 'rating',
  ratingOsc: 'rating',
  rsi: 'ratio',
  stoch: 'ratio',
  cci: 'ratio',
  adx: 'ratio',
  momentum: 'signed',
  ao: 'signed',
  macd: 'signed',
  macdSignal: 'signed',
  macdHist: 'signed',
  bollPos: 'ratio',
  bollWidth: 'span',
  keltPos: 'ratio',
  atr: 'price',
  atrPct: 'span',
  candles: 'candles',
  sma20: 'percent',
  sma50: 'percent',
  sma200: 'percent',
  ema20: 'percent',
  ema50: 'percent',
  ema200: 'percent',
  smaCross: 'percent',
  perfW: 'percent',
  perfM: 'percent',
  perf3M: 'percent',
  perf6M: 'percent',
  perfYtd: 'percent',
  perfY: 'percent',
  volatW: 'span',
  volatM: 'span',
  volatY: 'span',
  newHigh: 'days',
  newLow: 'days',
  beta: 'ratio',
} as const satisfies Record<string, TechnicalKind | 'price' | 'percent' | 'ratio'>;
export type TechnicalId = keyof typeof TECHNICAL;
export const TECHNICAL_IDS = Object.keys(TECHNICAL) as TechnicalId[];
export const isTechnical = (id: string): id is TechnicalId => id in TECHNICAL;

/** Parts of the menus: with all of them in one list nobody finds anything. */
export const TECHNICAL_GROUPS = {
  indicators: ['rating', 'ratingAvg', 'ratingOsc', 'rsi', 'stoch', 'cci', 'adx', 'momentum', 'ao', 'macd', 'macdSignal', 'macdHist', 'candles'],
  trend: ['sma20', 'sma50', 'sma200', 'ema20', 'ema50', 'ema200', 'smaCross', 'bollPos', 'bollWidth', 'keltPos', 'atr', 'atrPct'],
  performance: ['perfW', 'perfM', 'perf3M', 'perf6M', 'perfYtd', 'perfY', 'volatW', 'volatM', 'volatY', 'beta', 'newHigh', 'newLow'],
} as const satisfies Record<string, readonly TechnicalId[]>;
export type TechnicalGroup = keyof typeof TECHNICAL_GROUPS;
export const TECHNICAL_GROUP_IDS = Object.keys(TECHNICAL_GROUPS) as TechnicalGroup[];

export const TECHNICAL_SETS = {
  technical: ['price', 'pct', 'rating', 'rsi', 'macdHist', 'cci', 'ao', 'momentum', 'candles'],
  trend: ['price', 'pct', 'sma20', 'sma50', 'sma200', 'smaCross', 'bollPos', 'atrPct', 'newHigh'],
  performance: ['price', 'pct', 'perfW', 'perfM', 'perf3M', 'perf6M', 'perfYtd', 'perfY', 'volatM'],
} as const;

type Range = readonly [number | undefined, number | undefined];
const above: Range = [0, undefined];
const below: Range = [undefined, 0];
const grades: readonly Range[] = [[0.5, undefined], [0.1, undefined], [-0.1, 0.1], [undefined, -0.1], [undefined, -0.5]];
const distance: readonly Range[] = [above, [5, undefined], below, [undefined, -5]];
const changes: readonly Range[] = [above, [10, undefined], [25, undefined], below, [undefined, -10], [undefined, -25]];
const reaches: readonly Range[] = [[5, undefined], [20, undefined], [60, undefined], [250, undefined]];
const signs: readonly Range[] = [above, below];
const places: readonly Range[] = [[100, undefined], [80, undefined], [undefined, 20], [undefined, 0]];

/** Choices offered for a condition, [from, to] */
export const TECHNICAL_RANGES: Partial<Record<TechnicalId, readonly Range[]>> = {
  rating: grades,
  ratingAvg: grades,
  ratingOsc: grades,
  rsi: [[70, undefined], [50, 70], [30, 50], [undefined, 30]],
  stoch: [[80, undefined], [20, 80], [undefined, 20]],
  cci: [[100, undefined], [-100, 100], [undefined, -100]],
  adx: [[40, undefined], [25, undefined], [undefined, 20]],
  momentum: signs,
  ao: signs,
  macd: signs,
  macdSignal: signs,
  macdHist: signs,
  bollPos: places,
  bollWidth: [[undefined, 5], [undefined, 10], [20, undefined]],
  keltPos: places,
  atrPct: [[undefined, 1.5], [3, undefined], [5, undefined]],
  sma20: distance,
  sma50: distance,
  sma200: distance,
  ema20: distance,
  ema50: distance,
  ema200: distance,
  smaCross: signs,
  perfW: [above, [5, undefined], [10, undefined], below, [undefined, -5], [undefined, -10]],
  perfM: changes,
  perf3M: changes,
  perf6M: changes,
  perfYtd: changes,
  perfY: changes,
  volatW: [[undefined, 2], [3, undefined], [5, undefined]],
  volatM: [[undefined, 2], [3, undefined], [5, undefined]],
  volatY: [[undefined, 20], [40, undefined], [60, undefined]],
  newHigh: reaches,
  newLow: reaches,
  beta: [[1.5, undefined], [1, undefined], [0.8, 1.2], [undefined, 1], [undefined, 0.5]],
};

type Condition = { col: TechnicalId; from?: number; to?: number };
type Preset = { where: Condition[]; sort: TechnicalId; up: boolean; cols: keyof typeof TECHNICAL_SETS };
export const TECHNICAL_PRESETS = {
  strongBuy: { where: [{ col: 'rating', from: 0.5 }], sort: 'rating', up: false, cols: 'technical' },
  oversold: { where: [{ col: 'rsi', to: 30 }], sort: 'rsi', up: true, cols: 'technical' },
  overbought: { where: [{ col: 'rsi', from: 70 }], sort: 'rsi', up: false, cols: 'technical' },
  uptrend: { where: [{ col: 'sma50', from: 0 }, { col: 'smaCross', from: 0 }], sort: 'perf3M', up: false, cols: 'trend' },
  newHighs: { where: [{ col: 'newHigh', from: 20 }], sort: 'newHigh', up: false, cols: 'trend' },
  quiet: { where: [], sort: 'bollWidth', up: true, cols: 'trend' },
} as const satisfies Record<string, Preset>;
export type TechnicalPreset = keyof typeof TECHNICAL_PRESETS;

/** What a rating between -1 and 1 is called: the limits are those of the details. */
export function gradeOf(v: number): 'strongSell' | 'sell' | 'neutral' | 'buy' | 'strongBuy' {
  if (v < -0.5) return 'strongSell';
  if (v < -0.1) return 'sell';
  if (v <= 0.1) return 'neutral';
  return v <= 0.5 ? 'buy' : 'strongBuy';
}

/**
 * The candlestick patterns: the place of each is its bit in the column, as in `Patterns` of
 * `server/internal/stats/candles.go`; its code, which a condition has, is above 0 for bullish ones,
 * below for bearish ones and above 100 for the others.
 */
export const CANDLES: ReadonlyArray<readonly [code: number, id: string]> = [
  [1, 'abandonedBabyBull'], [-1, 'abandonedBabyBear'], [-2, 'darkCloudCover'], [101, 'doji'], [2, 'dojiStarBull'], [-3, 'dojiStarBear'],
  [-4, 'downsideTasukiGap'], [3, 'upsideTasukiGap'], [4, 'dragonflyDoji'], [-5, 'gravestoneDoji'], [5, 'engulfingBull'], [-6, 'engulfingBear'],
  [-7, 'eveningDojiStar'], [-8, 'eveningStar'], [6, 'morningDojiStar'], [7, 'morningStar'], [-9, 'fallingThreeMethods'], [8, 'risingThreeMethods'],
  [-10, 'fallingWindow'], [9, 'risingWindow'], [10, 'hammer'], [-11, 'hangingMan'], [11, 'invertedHammer'], [-12, 'shootingStar'],
  [12, 'haramiBull'], [-13, 'haramiBear'], [13, 'haramiCrossBull'], [-14, 'haramiCrossBear'], [14, 'kickingBull'], [-15, 'kickingBear'],
  [15, 'longLowerShadow'], [-16, 'longUpperShadow'], [16, 'marubozuWhite'], [-17, 'marubozuBlack'], [-18, 'onNeck'], [17, 'piercing'],
  [102, 'spinningTopBlack'], [103, 'spinningTopWhite'], [-19, 'threeBlackCrows'], [18, 'threeWhiteSoldiers'], [19, 'triStarBull'], [-20, 'triStarBear'],
  [20, 'tweezerBottom'], [-21, 'tweezerTop'],
];
export const CANDLE_SIDES = { bullish: [1, 99], bearish: [-99, -1], neutral: [100, 199] } as const;
export type CandleSide = keyof typeof CANDLE_SIDES;

/** The patterns in a value of the column. It has more bits than `&` can take. */
export const candlesIn = (bits: number): Array<readonly [number, string]> => CANDLES.filter((_, i) => Math.floor(bits / 2 ** i) % 2 === 1);
