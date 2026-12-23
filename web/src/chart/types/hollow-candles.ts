import { CandlestickSeries } from 'lightweight-charts';
import type { ChartTypeDef } from './registry';
import { NONE, seriesHandle } from './shared';

/** Hollow when the bar closed above its open; coloured by the change from the previous close. */
export const hollowCandles: ChartTypeDef = {
  id: 'hollow',
  title: 'type.hollow',
  icon: 'type-hollow',
  group: 0,
  defaults: {},
  options: [],
  create: (c) =>
    seriesHandle<'Candlestick'>(c, {
      series: CandlestickSeries,
      colorsInData: true,
      look: () => ({ borderVisible: true, wickVisible: c.settings.get().symbol.wick }),
      point: (i) => {
        const { open, high, low, close } = c.data.bars[i];
        const s = c.settings.get().symbol;
        const up = close >= (i > 0 ? c.data.bars[i - 1].close : open);
        const color = up ? s.up : s.down;
        return {
          open,
          high,
          low,
          close,
          color: close > open ? NONE : color,
          borderColor: color,
          wickColor: color,
        };
      },
    }),
};
