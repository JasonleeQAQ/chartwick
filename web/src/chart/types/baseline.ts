import { BaselineSeries, type LineWidth } from 'lightweight-charts';
import { sourceValue } from '../../ui/options';
import { MAIN } from '../panes';
import type { ChartTypeDef } from './registry';
import { seriesHandle } from './shared';

/** The base is a share of the pane's height, so its price changes when the chart is scrolled. */
export const baseline: ChartTypeDef = {
  id: 'baseline',
  title: 'type.baseline',
  icon: 'type-baseline',
  group: 2,
  defaults: {
    source: 'close',
    level: 50,
    width: 2,
    topLine: '#089981',
    bottomLine: '#f23645',
    topFill: 'rgba(8, 153, 129, 0.28)',
    bottomFill: 'rgba(242, 54, 69, 0.28)',
  },
  options: [
    { kind: 'source', key: 'source', label: 'type.opt.source' },
    { kind: 'range', key: 'level', label: 'type.opt.level', min: 0, max: 100 },
    { kind: 'color', key: 'topLine', label: 'type.opt.topLine' },
    { kind: 'color', key: 'topFill', label: 'type.opt.topFill', inline: true },
    { kind: 'color', key: 'bottomLine', label: 'type.opt.bottomLine' },
    { kind: 'color', key: 'bottomFill', label: 'type.opt.bottomFill', inline: true },
    { kind: 'lineWidth', key: 'width', label: 'type.opt.width' },
  ],
  create: (c) => {
    let base = NaN;
    const handle = seriesHandle<'Baseline'>(c, {
      series: BaselineSeries,
      colorsInData: true,
      look: () => {
        const o = c.typeOptions();
        return {
          topLineColor: o.topLine as string,
          bottomLineColor: o.bottomLine as string,
          topFillColor1: o.topFill as string,
          topFillColor2: 'rgba(0, 0, 0, 0)',
          bottomFillColor1: 'rgba(0, 0, 0, 0)',
          bottomFillColor2: o.bottomFill as string,
          lineWidth: o.width as LineWidth,
        };
      },
      point: (i) => ({ value: sourceValue(c.data.bars[i], c.typeOptions().source as string) }),
    });
    // Asked for with every picture: the scale moves with new bars, zooming, and a drag on the axis.
    handle.series.attachPrimitive({
      updateAllViews: () => {
        const height = c.panes.rect(MAIN)?.height ?? 0;
        const next = c.panes.yToPrice(MAIN, height * (1 - (c.typeOptions().level as number) / 100));
        if (next === null || height <= 0 || next === base) return;
        base = next;
        handle.series.applyOptions({ baseValue: { type: 'price', price: next } } as never);
      },
    });
    return handle;
  },
};
