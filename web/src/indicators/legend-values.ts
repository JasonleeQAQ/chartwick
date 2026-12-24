import type { ChartController } from '../chart/controller';
import type { LegendValue } from '../chart/legend';
import { formatVolume } from '../core/format';
import type { IndicatorRunResult } from '../net/types';
import { solid } from '../ui/color';
import { plotValues, type PlotValue } from './data';
import { rowExtras } from './legend-row';
import { lowerValue } from './lower';

/** What the legend shows of a result at a display bar, or of the latest. Numbers are to be read: they have the full colour of a faint line. */
export function legendValues(c: ChartController, result: IndicatorRunResult, index: number | null): LegendValue[] {
  const bar = index === null ? null : c.data.bars[index];
  const plots = plotValues(result, bar ? bar.srcTo : null).map((v) => ({ text: valueText(c, result, v), color: solid(v.color) }));
  return [...lowerValue(c, result), ...rowExtras.flatMap((x) => x.values(result)), ...plots];
}

/** Decimals a script asks for; without a wish (below 0) those of the symbol. */
export const digitsOf = (c: ChartController, wanted: number | undefined): number => (wanted === undefined || wanted < 0 ? c.decimals() : Math.min(8, wanted));

/** A value with the decimals it is read with, unless that would make another number of a small one. */
export function roundAsShown(v: number, digits: number): number {
  const shown = Number(v.toFixed(digits));
  return Math.abs(shown - v) > Math.abs(v) / 200 ? Number(v.toPrecision(4)) : shown;
}

/** A value as the script wants it written: volume shortened, percent, own digits, else as a price of the chart. */
export function valueText(c: ChartController, result: IndicatorRunResult, v: PlotValue): string {
  if (v.value === null) return '—';
  const format = v.format ?? result.format;
  if (format === 'volume') return formatVolume(v.value);
  const digits = digitsOf(c, v.precision ?? result.precision);
  if (format === 'percent') return `${v.value.toFixed(digits)}%`;
  return result.pane === 'overlay' && v.precision === undefined ? c.formatPrice(v.value) : v.value.toFixed(digits);
}
