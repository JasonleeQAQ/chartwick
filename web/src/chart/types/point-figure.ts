import { pointFigure as transform, type ColumnBar, type PointFigureOptions } from '../transforms/point-figure';
import { boxDefaults, boxSpecs, optionsOf } from './box-options';
import { ohlcView, type OhlcPoint } from './custom';
import type { ChartTypeDef } from './registry';
import { seriesHandle } from './shared';

interface Column extends OhlcPoint {
  rising: boolean;
  box: number;
  from: number;
  to: number;
  back: boolean;
}

/** Below this height a box has no room for a mark, and the column is drawn as one bar. */
const SMALLEST = 4;

/** Columns of X and O. */
export const pointFigure: ChartTypeDef = {
  id: 'pnf',
  title: 'type.pnf',
  icon: 'type-pnf',
  group: 4,
  defaults: { ...boxDefaults, source: 'close', reversal: 3, oneStepBack: false, up: '#089981', down: '#f23645', width: 1.5 },
  options: [
    ...boxSpecs(),
    { kind: 'int', key: 'reversal', label: 'type.opt.reversal', min: 1, max: 100 },
    {
      kind: 'bool',
      key: 'oneStepBack',
      label: 'type.opt.oneStepBack',
      tooltip: 'type.opt.oneStepBack.tip',
      when: (v) => v.reversal === 1,
    },
    {
      kind: 'select',
      key: 'source',
      label: 'type.opt.source',
      choices: [
        { value: 'close', label: 'type.opt.byClose' },
        { value: 'hl', label: 'type.opt.byHl' },
      ],
    },
    { kind: 'color', key: 'up', label: 'type.opt.x', group: 'type.opt.look' },
    { kind: 'color', key: 'down', label: 'type.opt.o' },
  ],
  transform: (o) => transform(optionsOf<PointFigureOptions>(o)),
  create: (c) => {
    const view = ohlcView<Column>((columns, { ctx, hpr, vpr, y, spacing, height }) => {
      const o = c.typeOptions() as { up: string; down: string; width: number };
      const half = Math.max(0.5, Math.min(spacing * 0.42, 40)) * hpr;
      ctx.lineWidth = Math.max(1, o.width * hpr);
      for (const p of columns) {
        const px = Math.abs(y(p.box) - y(p.box * 2)) || Math.abs(y(p.high) - y(p.high + p.box));
        const x = p.x * hpr;
        const mark = (level: number, cross: boolean): void => {
          const at = y(level * p.box) * vpr;
          const h = Math.max(0.5, (px / 2) * vpr - 1);
          if (at < -h || at > height + h) return;
          ctx.strokeStyle = cross ? o.up : o.down;
          ctx.beginPath();
          if (cross) {
            ctx.moveTo(x - half, at - h);
            ctx.lineTo(x + half, at + h);
            ctx.moveTo(x - half, at + h);
            ctx.lineTo(x + half, at - h);
          } else ctx.ellipse(x, at, half, h, 0, 0, Math.PI * 2);
          ctx.stroke();
        };
        if (px < SMALLEST || spacing < SMALLEST) {
          const top = y(p.high + p.box / 2) * vpr;
          ctx.fillStyle = p.rising ? o.up : o.down;
          ctx.fillRect(Math.round(x - half), Math.round(top), Math.max(1, Math.round(half * 2)), Math.max(1, Math.round(y(p.low - p.box / 2) * vpr - top)));
          continue;
        }
        const start = p.rising ? p.from : p.to;
        for (let k = p.from; k <= p.to; k++) mark(k, p.back && k === start ? !p.rising : p.rising);
      }
    });
    return seriesHandle<'Custom'>(c, {
      series: { custom: view as never },
      look: () => ({ color: (c.data.last?.up === false ? c.typeOptions().down : c.typeOptions().up) as string }),
      point: (i) => {
        const { open, high, low, close, up, box, from, to, back, last } = c.data.bars[i] as ColumnBar;
        return { open, high, low, close, rising: up, box, from, to, back, last, pad: box / 2 };
      },
    });
  },
};
