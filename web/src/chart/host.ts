import type { UndoStack } from '../core/undo';
import type { ChartController } from './controller';

/** Who knows the charts on screen (the layout). Features ask here instead of importing it. */
export interface ChartHost {
  active(): ChartController | null;
  all(): ChartController[];
  readonly undo: UndoStack;
  /** Change by the user: synced charts follow, and it can be undone. */
  setSymbol(symbol: string, c?: ChartController): void;
  setInterval(tf: string, c?: ChartController): void;
  /** This chart's interval changed by other means: synced charts take it over. */
  followInterval?(c: ChartController): void;
}

let host: ChartHost | null = null;

export const charts = {
  use(h: ChartHost | null): void {
    host = h;
  },
  get host(): ChartHost | null {
    return host;
  },
  active: (): ChartController | null => host?.active() ?? null,
  all: (): ChartController[] => host?.all() ?? [],
  get: (id: string): ChartController | undefined => host?.all().find((c) => c.id === id),
};

/** What commands about charts take: everything is optional and defaults to the active chart. */
export interface ChartArg {
  chart?: ChartController | string;
  pane?: string;
  price?: number;
  time?: number;
  ids?: string[];
  symbol?: string;
}

export const argOf = <T extends object = ChartArg>(arg: unknown): Partial<T> & ChartArg =>
  (arg && typeof arg === 'object' ? arg : {}) as Partial<T> & ChartArg;

/** The chart a command is about. */
export function chartOf(arg?: unknown): ChartController | null {
  const { chart } = argOf(arg);
  if (typeof chart === 'string') return charts.get(chart) ?? null;
  return chart ?? charts.active();
}

