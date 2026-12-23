import { kagi as transform, type KagiBar } from '../transforms/kagi';
import type { SizeOptions } from '../transforms/box';
import { boxDefaults, boxSpecs, optionsOf } from './box-options';
import { ohlcView, type OhlcPoint } from './custom';
import type { ChartTypeDef } from './registry';
import { seriesHandle } from './shared';

interface Leg extends OhlcPoint {
  yang: boolean;
  flip?: number;
  first: boolean;
}

/** Vertical lines joined at their ends; thick and in the up colour while the line is yang. */
export const kagi: ChartTypeDef = {
  id: 'kagi',
  title: 'type.kagi',
  icon: 'type-kagi',
  group: 4,
  defaults: { ...boxDefaults, up: '#089981', down: '#f23645', thick: 3, thin: 1 },
  options: [
    ...boxSpecs('type.opt.reversalMethod', 'type.opt.reversalSize'),
    { kind: 'color', key: 'up', label: 'type.opt.yang', group: 'type.opt.look' },
    { kind: 'lineWidth', key: 'thick', label: 'type.opt.width', inline: true, max: 6 },
    { kind: 'color', key: 'down', label: 'type.opt.yin' },
    { kind: 'lineWidth', key: 'thin', label: 'type.opt.width', inline: true, max: 6 },
  ],
  transform: (o) => transform(optionsOf<SizeOptions>(o)),
  create: (c) => {
    const view = ohlcView<Leg>((legs, { ctx, hpr, vpr, y, spacing }) => {
      const o = c.typeOptions() as { up: string; down: string; thick: number; thin: number };
      const width = (yang: boolean): number => Math.max(1, Math.round((yang ? o.thick : o.thin) * hpr));
      // Whole pixels, so that thin lines stay sharp.
      const vertical = (x: number, a: number, b: number, yang: boolean): void => {
        const w = width(yang);
        const top = Math.min(a, b);
        ctx.fillStyle = yang ? o.up : o.down;
        ctx.fillRect(Math.round(x * hpr - w / 2), Math.round(top * vpr), w, Math.max(1, Math.round(Math.abs(a - b) * vpr)));
      };
      for (const p of legs) {
        const from = y(p.open);
        const to = y(p.close);
        if (!p.first) {
          const w = width(p.yang);
          ctx.fillStyle = p.yang ? o.up : o.down;
          const left = Math.round((p.x - spacing) * hpr - w / 2);
          ctx.fillRect(left, Math.round(from * vpr - w / 2), Math.round(p.x * hpr + w / 2) - left, w);
        }
        if (p.flip === undefined) vertical(p.x, from, to, p.yang);
        else {
          const mid = y(p.flip);
          vertical(p.x, from, mid, p.yang);
          vertical(p.x, mid, to, !p.yang);
        }
      }
    });
    return seriesHandle<'Custom'>(c, {
      series: { custom: view as never },
      look: () => ({ color: lastColor() }),
      point: (i) => {
        const { open, high, low, close, yang, flip, last } = c.data.bars[i] as KagiBar;
        return { open, high, low, close, yang, flip, last, first: i === 0 };
      },
    });
    function lastColor(): string {
      const o = c.typeOptions();
      const b = c.data.last as KagiBar | undefined;
      return (b && b.yang !== (b.flip !== undefined) ? o.up : o.down) as string;
    }
  },
};
