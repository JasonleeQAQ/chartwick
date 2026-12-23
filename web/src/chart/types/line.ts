import { LineSeries, LineType, type LineWidth } from 'lightweight-charts';
import { sourceValue, type OptionSpec, type Values } from '../../ui/options';
import { lineStyle } from '../theme';
import type { ChartTypeDef } from './registry';
import { seriesHandle } from './shared';

const options: OptionSpec[] = [
  { kind: 'source', key: 'source', label: 'type.opt.source' },
  { kind: 'color', key: 'color', label: 'type.opt.color' },
  { kind: 'lineWidth', key: 'width', label: 'type.opt.width', inline: true },
  { kind: 'lineStyle', key: 'style', label: 'set.style', inline: true },
];
const defaults: Values = { source: 'close', color: '#2962ff', width: 2, style: 'solid' };

export const lineType = (
  id: string,
  icon: string,
  look: { lineType?: LineType; pointMarkersVisible?: boolean },
): ChartTypeDef => ({
  id,
  title: `type.${id}`,
  icon,
  group: 1,
  defaults,
  options,
  create: (c) =>
    seriesHandle<'Line'>(c, {
      series: LineSeries,
      colorsInData: true,
      look: () => {
        const o = c.typeOptions();
        return { color: o.color as string, lineWidth: o.width as LineWidth, lineStyle: lineStyle(o.style as string), ...look };
      },
      point: (i) => ({ value: sourceValue(c.data.bars[i], c.typeOptions().source as string) }),
    }),
});

export const line = lineType('line', 'type-line', { lineType: LineType.Simple });
