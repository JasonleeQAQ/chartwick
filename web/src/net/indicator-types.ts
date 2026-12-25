import type { StrategyProps, StrategyReport } from '../features/strategy/types';
import type { TileObject } from './tile-types';
import type { Adj, Session, Theme } from './types';

// --- Indicators & Pine ---

export type InputKind = 'int' | 'float' | 'bool' | 'source' | 'string' | 'timeframe' | 'color';

export interface InputSpec {
  id: string;
  index: number;
  title: string;
  /** The script gives none on purpose, `title` is made up */
  untitled?: boolean;
  kind: InputKind;
  default: unknown;
  value?: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  numOptions?: number[];
  group?: string;
  tooltip?: string;
  quiet?: boolean;
  /** Which input function it is of, where that says more than the kind */
  type?: 'enum' | 'session' | 'symbol' | 'text_area' | 'price' | 'time';
  /** Inputs with the same text share a line */
  inline?: string;
  /** Asked for as the script is added */
  confirm?: boolean;
  inactive?: boolean;
}

/** An error or a warning at a place in a script; lines and columns count from 1. */
export interface Diagnostic {
  message: string;
  /** The message in Chinese, where it is not the script's own words: see said() */
  zh?: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  /** The library it is in */
  file?: string;
}

export interface IndicatorInfo {
  id: string;
  name: string;
  short: string;
  category: string;
  /** 'native': computed in the browser, not known to the server; 'extra': of the folder of extras */
  kind: 'builtin' | 'upstream' | 'extra' | 'user' | 'native';
  /** Other names, for the search */
  alias?: string;
  /** The library's scripts also have a Chinese name and descriptions */
  nameZh?: string;
  desc?: string;
  descZh?: string;
  formula?: string;
  ref?: string;
  pane: 'overlay' | 'separate';
  inputs: InputSpec[];
  updatedAt?: number;
  error?: string;
  errorZh?: string;
  /** It can be run over many symbols: the Pine screener */
  scan?: boolean;
}

export interface ScriptError {
  kind: 'compile' | 'runtime' | 'timeout';
  error: string;
  zh?: string;
  line?: number;
  col?: number;
  endLine?: number;
  endCol?: number;
  bar?: number;
  /** When that bar opens */
  t?: number;
  file?: string;
  errors?: Diagnostic[];
}

export interface UserScript {
  id: string;
  name: string;
  source: string;
  pane: 'overlay' | 'separate';
  inputs: InputSpec[];
  compileError?: ScriptError;
  updatedAt: number;
  version?: number;
  kind?: ScriptKind;
}

export type ScriptKind = 'indicator' | 'strategy' | 'library';

export interface ScriptVersion {
  version: number;
  name: string;
  savedAt: number;
  lines: number;
  source?: string;
}

export interface CompileReport {
  ok: boolean;
  kind?: ScriptKind;
  title?: string;
  pane?: 'overlay' | 'separate';
  version?: number;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  inputs: InputSpec[];
  names?: OwnName[];
}

/** A name a script gives: what the variable holds or the function gives, as `array<float>` */
export interface OwnName {
  line: number;
  name: string;
  type: string;
}

export interface ReferenceItem {
  name: string;
  kind: 'function' | 'variable' | 'constant';
  type?: string;
  /** The last ends in … when it repeats */
  params?: string[];
  also?: string[];
  method?: string;
  en: string;
  zh: string;
}

export interface PineReference {
  items: ReferenceItem[];
  params: Record<string, { en: string; zh: string }>;
}

/** Where values are not to show, by the script's display argument */
export interface Shown {
  noScale?: boolean;
  noStatus?: boolean;
  noData?: boolean;
}

/** What a text is like beside its size and colour */
export interface TextLook {
  tooltip?: string;
  mono?: boolean;
  bold?: boolean;
  italic?: boolean;
}

export interface PlotResult extends Shown {
  index: number;
  title: string;
  style:
    | 'line'
    | 'linebr'
    | 'step'
    | 'stepbr'
    | 'stepdiamond'
    | 'histogram'
    | 'columns'
    | 'circles'
    | 'cross'
    | 'area'
    | 'areabr';
  color?: string;
  width: number;
  histbase?: number;
  offset?: number;
  hidden?: boolean;
  forceOverlay?: boolean;
  values: Array<number | null>;
  colors?: Array<string | null>;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
  trackPrice?: boolean;
  join?: boolean;
  format?: string;
  precision?: number;
  order?: number;
}

export interface HlineResult {
  index: number;
  title: string;
  price: number;
  color?: string;
  style: 'solid' | 'dashed' | 'dotted';
  width: number;
  order?: number;
}

export interface FillResult {
  index?: number;
  order?: number;
  title?: string;
  a: number;
  b: number;
  levels?: boolean;
  gradient?: boolean;
  color?: string;
  colors?: Array<string | null>;
  topValues?: Array<number | null>;
  bottomValues?: Array<number | null>;
  topColor?: string;
  bottomColor?: string;
  topColors?: Array<string | null>;
  bottomColors?: Array<string | null>;
}

export interface ShapePoint {
  t: number;
  v?: number;
  c?: string;
  tc?: string;
}

export interface ShapeResult extends Shown {
  index?: number;
  order?: number;
  /** Of arrows, in pixels */
  minHeight?: number;
  maxHeight?: number;
  title?: string;
  style: string;
  char?: string;
  location: string;
  size: string;
  color?: string;
  text?: string;
  textColor?: string;
  arrow?: boolean;
  forceOverlay?: boolean;
  points: ShapePoint[];
}

export interface LineObject {
  t1: number;
  dx1?: number;
  y1: number;
  t2: number;
  dx2?: number;
  y2: number;
  color?: string;
  style: string;
  width: number;
  extend?: string;
  overlay?: boolean;
}

export interface LabelObject extends TextLook {
  textAlign?: 'left' | 'right';
  t: number;
  dx?: number;
  y?: number;
  yloc: string;
  text: string;
  style: string;
  color?: string;
  textColor?: string;
  size: string;
  overlay?: boolean;
}

export interface BoxObject extends TextLook {
  extend?: string;
  textSize?: string;
  hAlign?: string;
  vAlign?: string;
  wrap?: boolean;
  t1: number;
  dx1?: number;
  t2: number;
  dx2?: number;
  top: number;
  bottom: number;
  border?: string;
  bg?: string;
  borderWidth?: number;
  borderStyle?: string;
  text?: string;
  textColor?: string;
  overlay?: boolean;
}

export interface IndicatorRunRequest {
  /** Properties of a strategy that differ from the script's */
  strategy?: StrategyProps;
  symbol: string;
  tf: string;
  id?: string;
  source?: string;
  inputs?: Record<string, unknown>;
  limit?: number;
  theme?: Theme;
  session?: Session;
  adj?: Adj;
  /** Replay: the last bar the script sees */
  to?: number;
  /** Replay: that bar as far as it has been seen */
  bar?: { t: number; o: number; h: number; l: number; c: number; v: number };
  /** Replay: the time inside that bar */
  until?: number;
  /** The result there is; the answer may then be an update of it */
  rev?: number;
  visibleFrom?: number;
  visibleTo?: number;
  sources?: Record<string, SourceRef>;
  calcTf?: string;
  waitClose?: boolean;
  profile?: boolean;
}

/** A plot of another indicator, in place of a price */
export interface SourceRef {
  id?: string;
  source?: string;
  inputs?: Record<string, unknown>;
  sources?: Record<string, SourceRef>;
  calcTf?: string;
  waitClose?: boolean;
  plot: number;
}

/** One bgcolor() or barcolor(): colour c on the bars from t1 to t2, both included */
export interface ColorRuns {
  index?: number;
  order?: number;
  title?: string;
  forceOverlay?: boolean;
  runs: Array<{ t1: number; t2: number; c: string }>;
}

export interface CandleResult extends Shown {
  index: number;
  order?: number;
  title: string;
  style: 'candles' | 'bars';
  offset?: number;
  hidden?: boolean;
  forceOverlay?: boolean;
  o: Array<number | null>;
  h: Array<number | null>;
  l: Array<number | null>;
  c: Array<number | null>;
  color?: string;
  colors?: Array<string | null>;
  wickColor?: string;
  wickColors?: Array<string | null>;
  borderColor?: string;
  borderColors?: Array<string | null>;
  format?: string;
  precision?: number;
}

export interface TableCell extends TextLook {
  col: number;
  row: number;
  text?: string;
  /** Percent of the pane; missing: as large as the text */
  w?: number;
  h?: number;
  tc?: string;
  bg?: string;
  hAlign: string;
  vAlign: string;
  size: string;
}

export interface TableObject {
  position: string;
  cols: number;
  rows: number;
  bg?: string;
  frame?: string;
  frameWidth?: number;
  border?: string;
  borderWidth?: number;
  overlay?: boolean;
  cells: TableCell[];
  /** First and last column and row: [col1, row1, col2, row2] */
  merges?: Array<[number, number, number, number]>;
}

export interface LineFillObject {
  a: LineObject;
  b: LineObject;
  color: string;
  overlay?: boolean;
}

export interface PolylineObject {
  points: Array<{ t: number; dx?: number; p: number }>;
  curved?: boolean;
  closed?: boolean;
  lineColor?: string;
  fillColor?: string;
  lineStyle: string;
  lineWidth: number;
  overlay?: boolean;
}

export interface LogLine {
  t: number;
  level: 'info' | 'warning' | 'error';
  msg: string;
  line?: number;
}

export interface AlertNote {
  t: number;
  kind: 'alert' | 'condition' | 'order';
  index?: number;
  line?: number;
  title?: string;
  message: string;
  freq?: string;
}

export interface LineCost {
  file?: string;
  line: number;
  count: number;
  ms: number;
  selfMs: number;
  steps: number;
}

/** What scripts can draw; all of it is optional. */
export interface Drawn {
  hlines?: HlineResult[];
  fills?: FillResult[];
  shapes?: ShapeResult[];
  lines?: LineObject[];
  labels?: LabelObject[];
  boxes?: BoxObject[];
  bgcolors?: ColorRuns[];
  barcolors?: ColorRuns[];
  candles?: CandleResult[];
  tables?: TableObject[];
  linefills?: LineFillObject[];
  polylines?: PolylineObject[];
  tiles?: TileObject[];
  logs?: LogLine[];
  alertEvents?: AlertNote[];
  /** Of a strategy() script; in a delta only the orders from t[0] on */
  strategy?: StrategyReport;
}

export interface LowerBars {
  tf: string;
  from: number;
  /** False where the source gives none */
  volume: boolean;
}

export interface IndicatorRunResult extends Drawn {
  id?: string;
  title: string;
  short: string;
  pane: 'overlay' | 'separate';
  precision: number;
  format: string;
  symbol: string;
  tf: string;
  t: number[];
  inputs: InputSpec[];
  plots: PlotResult[];
  warnings?: Diagnostic[];
  profile?: LineCost[];
  /** The script's alertcondition() calls */
  alertConditions?: Array<{ index: number; title: string; message?: string }>;
  /** It calls alert() */
  hasAlertCalls?: boolean;
  explicitOrder?: boolean;
  aboveChart?: boolean;
  scale?: 'left' | 'right' | 'none';
  /** To be run again as the view moves */
  visibleRange?: boolean;
  isStrategy?: boolean;
  /** It was worked out on this timeframe, not on the chart's */
  calcTf?: string;
  /** What the script asks for */
  scriptTf?: string;
  waitClose?: boolean;
  session?: Session;
  /** Smaller bars of the symbol the values are estimated from; `from` in seconds */
  lower?: LowerBars;
  /** Areas whose central banks figures in it are from (US, EA …), for the words those ask for */
  banks?: string[];
  /** Names this result: a subscription that gives it back only gets what changed since. */
  rev?: number;
  cached: boolean;
  computeMs: number;
}

export interface IndicatorSubMsg extends Pick<IndicatorRunRequest, 'strategy' | 'sources' | 'calcTf' | 'waitClose' | 'visibleFrom' | 'visibleTo'> {
  key: string;
  id?: string;
  source?: string;
  inputs?: Record<string, unknown>;
  limit?: number;
  theme?: Theme;
  rev?: number;
}

export interface WSIndicatorUpdateMsg extends Drawn {
  type: 'indicator_update';
  /** Cell id given in sub_chart / sub_indicators; missing means ''. */
  chart?: string;
  key: string;
  symbol: string;
  tf: string;
  session?: Session;
  lower?: LowerBars;
  banks?: string[];
  rev?: number;
  delta: boolean;
  t: number[];
  plots: PlotResult[];
  /** Parts that are as they were, and so left out */
  same?: string[];
}

/** A subscribed script failed on the live bars; sent once until it runs again. */
export interface WSIndicatorErrorMsg extends ScriptError {
  type: 'indicator_error';
  chart?: string;
  key: string;
}

