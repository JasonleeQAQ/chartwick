import { FONT } from '../theme';
import { ohlcView } from './custom';
import type { ChartTypeDef } from './registry';
import { seriesHandle } from './shared';

/** A box from low to high per bar, with both prices written on it when there is room. */
export const highLow: ChartTypeDef = {
  id: 'highlow',
  title: 'type.highlow',
  icon: 'type-highlow',
  group: 2,
  defaults: { color: 'rgba(41, 98, 255, 0.55)', border: false, borderColor: '#2962ff', labels: true },
  options: [
    { kind: 'color', key: 'color', label: 'type.opt.color' },
    { kind: 'bool', key: 'border', label: 'set.border' },
    { kind: 'color', key: 'borderColor', label: 'type.opt.color', inline: true },
    { kind: 'bool', key: 'labels', label: 'type.opt.labels' },
  ],
  create: (c) => {
    const view = ohlcView(
      (points, { ctx, hpr, vpr, y, spacing }) => {
        const o = c.typeOptions();
        ctx.fillStyle = o.color as string;
        const w = Math.max(1, Math.round(spacing * 0.7 * hpr));
        const line = Math.max(1, Math.floor(hpr));
        ctx.strokeStyle = o.borderColor as string;
        ctx.lineWidth = line;
        for (const p of points) {
          const top = Math.round(y(p.high) * vpr);
          const h = Math.max(1, Math.round(y(p.low) * vpr) - top);
          const left = Math.round(p.x * hpr - w / 2);
          ctx.fillRect(left, top, w, h);
          if (o.border !== true || w < 3 * line) continue;
          ctx.strokeRect(left + line / 2, top + line / 2, w - line, Math.max(h - line, 1));
        }
        if (o.labels !== true || spacing < 44) return;
        ctx.fillStyle = c.palette().text;
        ctx.font = `${Math.round(10 * vpr)}px ${FONT}`;
        ctx.textAlign = 'center';
        for (const p of points) {
          ctx.textBaseline = 'bottom';
          ctx.fillText(c.formatPrice(p.high), p.x * hpr, (y(p.high) - 2) * vpr);
          ctx.textBaseline = 'top';
          ctx.fillText(c.formatPrice(p.low), p.x * hpr, (y(p.low) + 3) * vpr);
        }
      },
    );
    return seriesHandle<'Custom'>(c, {
      series: { custom: view as never },
      look: () => ({ color: c.typeOptions().color as string }),
      point: (i) => pick(c.data.bars[i]),
    });
  },
};

const pick = ({ open, high, low, close }: { open: number; high: number; low: number; close: number }) => ({
  open,
  high,
  low,
  close,
});
