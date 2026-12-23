import { ohlcView, type OhlcPoint } from './custom';
import type { ChartTypeDef } from './registry';
import { isUp, NONE, seriesHandle } from './shared';

interface Candle extends OhlcPoint {
  volume: number;
  up: boolean;
}

/**
 * Candles as wide as their share of the largest volume on screen. The time axis keeps equal
 * steps, so the busiest bar fills its step and all others are narrower. Without any volume
 * all have the usual width.
 */
export const volumeCandles: ChartTypeDef = {
  id: 'volcandles',
  title: 'type.volcandles',
  icon: 'type-volcandles',
  group: 0,
  defaults: {},
  options: [],
  candles: true,
  create: (c) => {
    const view = ohlcView<Candle>((points, { ctx, hpr, vpr, y, spacing }) => {
      const s = c.settings.get().symbol;
      const most = points.reduce((m, p) => Math.max(m, p.volume), 0);
      const step = spacing * hpr;
      const line = Math.max(1, Math.floor(hpr));
      for (const p of points) {
        // Even widths keep the wick in the middle; a gap of a pixel separates full neighbours.
        // A body no wider than its wick would not be seen as one.
        const least = step >= 5 * line ? 3 * line : line;
        const full = Math.max(least, Math.floor(most > 0 ? (step - line) * (p.volume / most) : step * 0.75));
        const w = full <= line ? line : full - ((full - line) % 2);
        const x = Math.round(p.x * hpr - line / 2);
        const left = x - (w - line) / 2;
        const top = Math.round(y(Math.max(p.open, p.close)) * vpr);
        const h = Math.max(line, Math.round(y(Math.min(p.open, p.close)) * vpr) - top);
        if (s.wick) {
          ctx.fillStyle = p.up ? s.wickUp : s.wickDown;
          const high = Math.round(y(p.high) * vpr);
          ctx.fillRect(x, high, line, Math.max(0, top - high));
          ctx.fillRect(x, top + h, line, Math.max(0, Math.round(y(p.low) * vpr) - top - h));
        }
        const body = s.body ? (p.up ? s.up : s.down) : NONE;
        const border = p.up ? s.borderUp : s.borderDown;
        if (s.border && border !== body) {
          ctx.fillStyle = border;
          if (w <= 2 * line || h <= 2 * line) {
            ctx.fillRect(left, top, w, h);
            continue;
          }
          ctx.fillRect(left, top, w, line);
          ctx.fillRect(left, top + h - line, w, line);
          ctx.fillRect(left, top, line, h);
          ctx.fillRect(left + w - line, top, line, h);
          ctx.fillStyle = body;
          ctx.fillRect(left + line, top + line, w - 2 * line, h - 2 * line);
        } else {
          ctx.fillStyle = body;
          ctx.fillRect(left, top, w, h);
        }
      }
    });
    return seriesHandle<'Custom'>(c, {
      series: { custom: view as never },
      look: () => {
        const s = c.settings.get().symbol;
        return { color: c.data.length === 0 || isUp(c, c.data.length - 1) ? s.up : s.down };
      },
      point: (i) => {
        const { open, high, low, close, volume } = c.data.bars[i];
        return { open, high, low, close, volume, up: isUp(c, i) };
      },
    });
  },
};
