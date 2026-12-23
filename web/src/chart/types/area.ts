import { AreaSeries, type LineWidth } from 'lightweight-charts';
import { sourceValue } from '../../ui/options';
import type { ChartTypeDef } from './registry';
import { seriesHandle } from './shared';

export const area: ChartTypeDef = {
  id: 'area',
  title: 'type.area',
  icon: 'type-area',
  group: 2,
  defaults: {
    source: 'close',
    color: '#2962ff',
    width: 2,
    top: 'rgba(41, 98, 255, 0.28)',
    bottom: 'rgba(41, 98, 255, 0.02)',
  },
  options: [
    { kind: 'source', key: 'source', label: 'type.opt.source' },
    { kind: 'color', key: 'color', label: 'type.opt.color' },
    { kind: 'lineWidth', key: 'width', label: 'type.opt.width', inline: true },
    { kind: 'color', key: 'top', label: 'type.opt.top' },
    { kind: 'color', key: 'bottom', label: 'type.opt.bottom' },
  ],
  create: (c) =>
    seriesHandle<'Area'>(c, {
      series: AreaSeries,
      colorsInData: true,
      look: () => {
        const o = c.typeOptions();
        return {
          lineColor: o.color as string,
          lineWidth: o.width as LineWidth,
          topColor: o.top as string,
          bottomColor: o.bottom as string,
        };
      },
      point: (i) => ({ value: sourceValue(c.data.bars[i], c.typeOptions().source as string) }),
    }),
};
