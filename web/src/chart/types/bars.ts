import { BarSeries } from 'lightweight-charts';
import type { ChartTypeDef } from './registry';
import { isUp, seriesHandle } from './shared';

export const ohlcBars: ChartTypeDef = {
  id: 'bars',
  title: 'type.bars',
  icon: 'type-bars',
  group: 0,
  defaults: { thin: true },
  options: [{ kind: 'bool', key: 'thin', label: 'type.opt.thin' }],
  create: (c) =>
    seriesHandle<'Bar'>(c, {
      series: BarSeries,
      colorsInData: true,
      look: () => {
        const s = c.settings.get().symbol;
        return { upColor: s.up, downColor: s.down, thinBars: c.typeOptions().thin === true };
      },
      point: (i) => {
        const { open, high, low, close } = c.data.bars[i];
        const s = c.settings.get().symbol;
        return { open, high, low, close, color: isUp(c, i) ? s.up : s.down };
      },
    }),
};
