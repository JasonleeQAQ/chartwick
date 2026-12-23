import { CandlestickSeries } from 'lightweight-charts';
import { withAlpha } from '../../ui/color';
import type { ChartController } from '../controller';
import type { ChartTypeDef, MainSeriesHandle } from './registry';
import { isUp, NONE, seriesHandle } from './shared';

export function candleHandle(c: ChartController): MainSeriesHandle {
  const s = () => c.settings.get().symbol;
  return seriesHandle<'Candlestick'>(c, {
    series: CandlestickSeries,
    // Colours by the previous close cannot come from the series options.
    colorsInData: true,
    look: () => {
      const o = s();
      return {
        upColor: o.body ? o.up : NONE,
        downColor: o.body ? o.down : NONE,
        borderVisible: o.border,
        borderUpColor: o.borderUp,
        borderDownColor: o.borderDown,
        wickVisible: o.wick,
        wickUpColor: o.wickUp,
        wickDownColor: o.wickDown,
      };
    },
    point: (i) => {
      const { open, high, low, close } = c.data.bars[i];
      const o = s();
      const up = isUp(c, i);
      if (c.data.bars[i].ghost) {
        const color = up ? o.borderUp : o.borderDown;
        return { open, high, low, close, color: withAlpha(color, 0.15), borderColor: withAlpha(color, 0.6), wickColor: withAlpha(color, 0.6) };
      }
      if (up === close >= open) return { open, high, low, close };
      return {
        open,
        high,
        low,
        close,
        color: o.body ? (up ? o.up : o.down) : NONE,
        borderColor: up ? o.borderUp : o.borderDown,
        wickColor: up ? o.wickUp : o.wickDown,
      };
    },
  });
}

export const candles: ChartTypeDef = {
  id: 'candles',
  title: 'type.candles',
  icon: 'type-candles',
  group: 0,
  defaults: {},
  options: [],
  candles: true,
  create: candleHandle,
};
