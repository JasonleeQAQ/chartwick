import type { ISeriesApi, SeriesType, Time } from 'lightweight-charts';
import { isObj } from '../../core/left';
import type { OptionSpec, Values } from '../../ui/options';
import type { ChartController } from '../controller';
import type { Transform } from '../data';

export type ChartTypeId = string;
export type AnySeries = ISeriesApi<SeriesType, Time>;

export interface MainSeriesHandle {
  /** Holds the price scale, price lines and primitives of the main pane. */
  readonly series: AnySeries;
  /** Further series the type draws */
  readonly extra: readonly AnySeries[];
  /** Hands all display bars over. */
  setData(): void;
  /** Display bars from this index on changed; earlier ones did not. */
  update(from: number): void;
  /** Settings, theme or the type's options changed. */
  restyle(): void;
  /** The visible range changed (types whose look depends on it). */
  onRange?(): void;
  destroy(): void;
}

export interface ChartTypeDef {
  id: ChartTypeId;
  /** i18n key */
  title: string;
  icon: string;
  /** Menu group: 0 bars, 1 lines, 2 areas, 3 other, 4 price based, 5 volume and time by price */
  group: number;
  defaults: Values;
  options: OptionSpec[];
  /** Shows volume itself: the columns below the bars would only be in the way */
  ownVolume?: boolean;
  /** Drawn as candles: body, border and wick can be set */
  candles?: boolean;
  /** Pixels per bar to zoom in to when the user chooses it, so that what is inside a bar can be read */
  readable?: number;
  /** Builds display bars from source bars; without it both are the same. */
  transform?(options: Values): Transform;
  create(c: ChartController): MainSeriesHandle;
}

const types = new Map<ChartTypeId, ChartTypeDef>();

export function registerChartType(...defs: ChartTypeDef[]): void {
  for (const d of defs) types.set(d.id, d);
}

export const typeOf = (id: ChartTypeId): ChartTypeDef | undefined => types.get(id);

/** The definition; candles when the id is unknown (a type of a newer version). */
export function chartType(id: ChartTypeId): ChartTypeDef {
  const def = types.get(id) ?? types.get('candles');
  if (!def) throw new Error('no chart types registered');
  return def;
}

/** In a menu, whenever they were registered */
const ORDER = ['candles', 'hollow', 'volcandles', 'bars', 'line', 'markers', 'step', 'area', 'hlc', 'baseline', 'columns', 'highlow', 'heikin', 'renko', 'linebreak', 'kagi', 'pnf', 'range', 'footprint', 'tpo', 'svp'];
const place = (d: ChartTypeDef): number => d.group * 100 + ORDER.indexOf(d.id);

export const chartTypes = (): ChartTypeDef[] => Array.from(types.values()).sort((a, b) => place(a) - place(b));

/** Loads the types the first screen does without when a stored chart is of one of them, or keeps its options. */
export async function typesFor(stored: unknown): Promise<void> {
  const list = isObj(stored) && Array.isArray(stored.charts) ? (stored.charts as unknown[]).filter(isObj) : [];
  const ids = list.flatMap((c) => [c.type ?? 'candles', ...(isObj(c.typeOptions) ? Object.keys(c.typeOptions) : [])]);
  // Without them the charts show candles, and what was stored stays stored.
  if (ids.some((id) => typeof id === 'string' && !types.has(id))) await import('./more').catch(() => undefined);
}
