import { ohlcView, type VisiblePoint } from './custom';
import type { ChartTypeDef } from './registry';
import { seriesHandle } from './shared';

/** Lines through highs, lows and closes, with the space on both sides of the close filled. */
export const hlcArea: ChartTypeDef = {
  id: 'hlc',
  title: 'type.hlc',
  icon: 'type-hlc',
  group: 2,
  defaults: {
    high: '#089981',
    low: '#f23645',
    close: '#868993',
    fillUp: 'rgba(8, 153, 129, 0.2)',
    fillDown: 'rgba(242, 54, 69, 0.2)',
  },
  options: [
    { kind: 'color', key: 'high', label: 'type.opt.high' },
    { kind: 'color', key: 'close', label: 'type.opt.close' },
    { kind: 'color', key: 'low', label: 'type.opt.low' },
    { kind: 'color', key: 'fillUp', label: 'type.opt.fillUp' },
    { kind: 'color', key: 'fillDown', label: 'type.opt.fillDown' },
  ],
  create: (c) => {
    const view = ohlcView(
      (points, { ctx, hpr, vpr, y }) => {
        if (points.length === 0) return;
        const o = c.typeOptions() as Record<string, string>;
        const path = (value: (p: VisiblePoint) => number, back = false): void => {
          const list = back ? points.slice().reverse() : points;
          list.forEach((p, i) => {
            const at = [p.x * hpr, y(value(p)) * vpr] as const;
            if (i === 0 && !back) ctx.moveTo(...at);
            else ctx.lineTo(...at);
          });
        };
        const fill = (a: (p: VisiblePoint) => number, b: (p: VisiblePoint) => number, color: string): void => {
          ctx.beginPath();
          path(a);
          path(b, true);
          ctx.closePath();
          ctx.fillStyle = color;
          ctx.fill();
        };
        const stroke = (a: (p: VisiblePoint) => number, color: string, width: number): void => {
          ctx.beginPath();
          path(a);
          ctx.strokeStyle = color;
          ctx.lineWidth = width * hpr;
          ctx.lineJoin = 'round';
          ctx.stroke();
        };
        fill((p) => p.high, (p) => p.close, o.fillUp);
        fill((p) => p.close, (p) => p.low, o.fillDown);
        stroke((p) => p.high, o.high, 1);
        stroke((p) => p.low, o.low, 1);
        stroke((p) => p.close, o.close, 2);
      },
    );
    return seriesHandle<'Custom'>(c, {
      series: { custom: view as never },
      look: () => ({ color: c.typeOptions().close as string }),
      point: (i) => {
        const { open, high, low, close } = c.data.bars[i];
        return { open, high, low, close };
      },
    });
  },
};
