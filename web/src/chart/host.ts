import type { UndoStack } from '../core/undo';
import type { ChartController } from './controller';
import { settingsPatch, type ChartSettings, type SettingsPatch } from './settings';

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

/** Changes settings as an undoable step. */
export function editSettings(c: ChartController, patch: SettingsPatch, label: string): void {
  const before = c.settings.get();
  c.settings.update(patch);
  recordSettings(c, before, label);
}

/** Records the way from `before` to the current settings. */
export function recordSettings(c: ChartController, before: ChartSettings, label: string): void {
  const after = c.settings.get();
  if (JSON.stringify(settingsPatch(before)) === JSON.stringify(settingsPatch(after))) return;
  c.undo.push({
    label,
    undo: () => c.settings.replace(before),
    redo: () => c.settings.replace(after),
    mergeKey: `settings:${c.id}:${label}`,
  });
}

/** Runs a change and records how to get back; `take` reads the state, `put` writes it. */
export function editValue<T>(c: ChartController, label: string, take: () => T, put: (v: T) => void, fn: () => void): void {
  const before = take();
  fn();
  const after = take();
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  c.undo.push({ label, undo: () => put(before), redo: () => put(after) });
}
