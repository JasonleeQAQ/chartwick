import { HistogramSeries } from 'lightweight-charts';
import { sourceValue } from '../../ui/options';
import type { ChartTypeDef } from './registry';
import { seriesHandle } from './shared';

export const columns: ChartTypeDef = {
  id: 'columns',
  title: 'type.columns',
  icon: 'type-columns',
  group: 2,
  defaults: { source: 'close' },
  options: [{ kind: 'source', key: 'source', label: 'type.opt.source' }],
  create: (c) =>
    seriesHandle<'Histogram'>(c, {
      series: HistogramSeries,
      colorsInData: true,
      look: () => ({ base: 0 }),
      point: (i) => {
        const s = c.settings.get().symbol;
        const b = c.data.bars[i];
        const prev = i > 0 ? c.data.bars[i - 1].close : b.open;
        return {
          value: sourceValue(b, c.typeOptions().source as string),
          color: b.close >= prev ? s.up : s.down,
        };
      },
    }),
};
