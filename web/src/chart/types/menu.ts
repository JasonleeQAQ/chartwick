import { types, type ChartTypeDef } from './registry';

/** In a menu, whenever they were registered */
const ORDER = ['candles', 'hollow', 'volcandles', 'bars', 'line', 'markers', 'step', 'area', 'hlc', 'baseline', 'columns', 'highlow', 'heikin', 'renko', 'linebreak', 'kagi', 'pnf', 'range', 'footprint', 'tpo', 'svp'];

const place = (d: ChartTypeDef): number => d.group * 100 + ORDER.indexOf(d.id);

export const chartTypes = (): ChartTypeDef[] => Array.from(types.values()).sort((a, b) => place(a) - place(b));
