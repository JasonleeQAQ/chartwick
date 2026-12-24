import type { IndicatorStyles } from '../indicators/styles';
import type { StrategyProps } from '../features/strategy/types';
import type { Left } from '../core/left';
import type { Adj, Session } from '../net/types';
import type { SettingsPatch } from './settings';
import type { ChartTypeId } from './types/registry';

export type ScaleMode = 'normal' | 'percent' | 'indexed' | 'log';

/** State of a pane's price scale; missing fields are the defaults (auto, normal, not inverted). */
export interface ScaleState {
  /** false: the user set the range by hand */
  auto?: boolean;
  mode?: ScaleMode;
  invert?: boolean;
  /** Price units per bar at equal pixels; kept while zooming */
  ratio?: number;
}

export interface PaneState {
  id: string;
  /** Share of the height, relative to the other panes */
  stretch: number;
  collapsed?: boolean;
  scale?: ScaleState;
}

/** 'same': the scale of its pane; 'second': the one on the other side; 'none': a hidden one of its own */
export type CompareScale = 'same' | 'second' | 'none';
export type CompareLook = 'line' | 'step' | 'area' | 'candles' | 'bars';

/** A symbol compared with the chart's; missing fields are the defaults. */
export interface CompareState {
  key: string;
  symbol: string;
  type?: CompareLook;
  source?: string;
  color?: string;
  width?: number;
  up?: string;
  down?: string;
  visible?: boolean;
  pane?: string;
  scale?: CompareScale;
  /** With scale 'none': the axis of a further scale, `right2`, `left3` …; those with the same one share it */
  axis?: string;
  /** Only on intervals between these two (seconds of a bar) */
  only?: { from?: number; to?: number };
}

/** 'pane': its pane's main scale; 'second': the one on the other side; 'none': a hidden one of its own */
export type IndicatorScale = 'pane' | 'second' | 'none';

export interface IndicatorInstance {
  key: string;
  /** Catalogue id; missing for a preview of unsaved source */
  id: string;
  inputs?: Record<string, unknown>;
  /** Properties of a strategy the user set over the script's */
  strategy?: StrategyProps;
  visible: boolean;
  /** Pane it was moved to; missing: where the script itself belongs */
  pane?: string;
  /** Default 'pane' */
  scale?: IndicatorScale;
  /** With scale 'none': the axis of a further scale, as for a compared symbol */
  axis?: string;
  /** -1: behind the bars */
  layer?: -1 | 1;
  /** Drawn only from and up to these intervals (inclusive) */
  intervals?: { from?: string; to?: string };
  /** By class of interval: from and to counted in its unit, or false; missing: all */
  spans?: IntervalSpans;
  /** The user's look in place of the script's */
  styles?: IndicatorStyles;
  /** Its tables stand in the panel for what scripts write; missing: over the bars, as the script says */
  tables?: 'below';
  /** Worked out on this longer interval; missing: the chart's */
  calcTf?: string;
  /** With calcTf: only bars of it that are over */
  waitClose?: boolean;
  /** Source inputs that take a plot of another indicator of this chart, or a price of another symbol (`symbol:…`), by input id */
  sources?: Record<string, { key: string; plot: number }>;
}

export type IntervalClass = 'seconds' | 'minutes' | 'hours' | 'days' | 'weeks' | 'months';
export type IntervalSpans = Partial<Record<IntervalClass, false | { from: number; to: number }>>;

/** Everything stored about one chart. */
export interface ChartCellState {
  id: string;
  symbol: string;
  tf: string;
  /** The interval in seconds it goes back to at the next symbol that has such bars; `tf` stands in for it */
  secondsTf?: string;
  type: ChartTypeId;
  /** Options by type id, so that switching back finds them again */
  typeOptions?: Record<string, Record<string, unknown>>;
  session?: Session;
  /** 'splits': the dividends are left in a stock's older prices; 'back': no jumps where a future changes its month */
  adj?: Adj;
  settings?: SettingsPatch;
  scale?: ScaleState;
  panes?: PaneState[];
  /** Scales on the other side, by pane; further ones by `<pane>@<axis>` */
  secondScales?: Record<string, ScaleState>;
  /** Mode of the main scale before comparing turned it into percent */
  scaleBefore?: ScaleMode;
  compares?: CompareState[];
  indicators: IndicatorInstance[];
  barSpacing?: number;
  /** Colour of the group whose charts change symbol and interval together (see layout/groups.ts) */
  group?: string;
  /** Visible time range, only when it is not at the latest bar */
  range?: { from: number; to: number };
  /** Only while it is open: what of the stored chart could not be taken over; it is stored where it was */
  left?: Left[];
}
