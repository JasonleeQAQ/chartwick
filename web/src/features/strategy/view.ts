import { Emitter } from '../../core/events';
import { prefs } from '../../core/store';
import type { PeriodUnit } from './types';

export type AnalysisPart = 'breakdown' | 'periods' | 'distribution' | 'streaks' | 'times' | 'margin';
export const ANALYSIS_PARTS: AnalysisPart[] = ['breakdown', 'periods', 'distribution', 'streaks', 'times', 'margin'];

/** How the user likes to look at results; the same for all strategies. */
export interface StrategyView {
  /** On the equity chart */
  hold: boolean;
  drawdown: boolean;
  excursions: boolean;
  swings: boolean;
  unit: 'money' | 'percent';
  axis: 'time' | 'trade';
  /** On the price chart */
  marks: boolean;
  names: boolean;
  quantities: boolean;
  lines: boolean;
  /** Columns of the list of trades that are hidden */
  hiddenColumns: string[];
  analysis: AnalysisPart;
  breakdown: 'total' | 'side' | 'signal';
  period: PeriodUnit;
  streak: 'count' | 'money';
  times: 'hour' | 'weekday' | 'month';
}

const DEFAULTS: StrategyView = {
  hold: true,
  drawdown: true,
  excursions: false,
  swings: false,
  unit: 'money',
  axis: 'time',
  marks: true,
  names: true,
  quantities: true,
  lines: true,
  hiddenColumns: [],
  analysis: 'breakdown',
  breakdown: 'total',
  period: 'month',
  streak: 'count',
  times: 'hour',
};

/** The switches of the two charts, by their names in the menus. */
export type ViewFlag = 'hold' | 'drawdown' | 'excursions' | 'swings' | 'marks' | 'names' | 'quantities' | 'lines';

const KEY = 'strategyView';

class View {
  readonly events = new Emitter<{ changed: keyof StrategyView }>();
  get = (): StrategyView => ({ ...DEFAULTS, ...prefs.get<Partial<StrategyView>>(KEY, {}) });

  set<K extends keyof StrategyView>(key: K, value: StrategyView[K]): void {
    prefs.set(KEY, { ...prefs.get<Partial<StrategyView>>(KEY, {}), [key]: value });
    this.events.emit('changed', key);
  }

  toggle(key: ViewFlag): void {
    this.set(key, !this.get()[key]);
  }
}

export const view = new View();
