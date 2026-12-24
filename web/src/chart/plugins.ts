import { Emitter, type Unsub } from '../core/events';
import type { MenuContext, MenuTarget } from '../core/contextmenu';
import type { ChartController } from './controller';
import type { PointerInfo } from './pointer';
import type { ChartCellState } from './state';

/**
 * Adds a feature to a chart. `attach` runs once per chart; what it returns runs when
 * the chart goes away or the plugin is removed. A plugin reaches the chart only through the controller.
 */
export interface ChartPlugin {
  readonly id: string;
  attach(c: ChartController): void | Unsub;
  /** Fields of the stored chart state this plugin owns */
  snapshot?(): Partial<ChartCellState>;
  /** Called before the chart is drawn as a picture */
  picture?(): InPicture;
}

/** What a plugin adds to a picture of the chart; what it takes out of it comes back with `done`. */
export interface InPicture {
  /** In pixels of the page, from the corner of the chart */
  paint?(ctx: CanvasRenderingContext2D): void;
  done?(): void;
}

const factories: Array<() => ChartPlugin> = [];

/** `add`: for the charts that are there already. */
export const pluginEvents = new Emitter<{ add: () => ChartPlugin }>();

/** Every chart gets one of these, also those on screen. */
export function registerChartPlugin(make: () => ChartPlugin): void {
  factories.push(make);
  pluginEvents.emit('add', make);
}

/**
 * True while plugins are still being loaded (app/later.ts). What they own in a stored chart
 * is kept as it was until they are there.
 */
export const morePlugins = { expected: false };

export const chartPlugins = (): ChartPlugin[] => factories.map((f) => f());

/** What lies under the pointer, for the context menu, the cursor, clicks and double clicks. */
export interface Hit {
  target: MenuTarget;
  ids?: string[];
  data?: unknown;
  /** Name shown as the menu's heading on phones */
  title?: string;
  cursor?: string;
  /** Command to run on a double click, with the menu context as its argument */
  open?: string;
}

export interface HitTester {
  /** Smaller is asked first: drawings 10, lines (alerts, orders) 20, indicators 30, bars 40 */
  order: number;
  test(p: PointerInfo): Hit | null;
}

export const HIT = { bell: 5, drawing: 10, line: 20, indicator: 30, series: 40, volume: 50 } as const;

/** Context for a menu or a command about something on a chart. */
export type ChartMenuContext = MenuContext & { chart: ChartController };
