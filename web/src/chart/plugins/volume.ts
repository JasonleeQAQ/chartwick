import { HistogramSeries, type ISeriesApi, type Time, type UTCTimestamp } from 'lightweight-charts';
import { t } from '../../core/i18n';
import type { ChartController } from '../controller';
import { HIT, type ChartPlugin } from '../plugins';
import { MAIN } from '../panes';
import { chartType } from '../types/registry';
import { isUp } from '../types/shared';

const SCALE = 'volume';

/** Volume columns at the bottom of the price pane. */
export class VolumePlugin implements ChartPlugin {
  readonly id = 'volume';

  attach(c: ChartController): () => void {
    let series: ISeriesApi<'Histogram', Time> | null = null;
    let count = 0;
    const point = (i: number) => {
      const s = c.settings.get().volume;
      const b = c.data.bars[i];
      return {
        time: c.data.axis[i] as UTCTimestamp,
        value: b.volume,
        color: isUp(c, i) ? s.up : s.down,
      };
    };
    const setData = (): void => {
      count = c.data.length;
      series?.setData(Array.from({ length: count }, (_, i) => point(i)));
    };
    const sync = (): void => {
      const s = c.settings.get().volume;
      const show = s.visible && c.info?.hasVolume !== false && !chartType(c.type).ownVolume;
      if (!show) {
        if (series) c.lwc.removeSeries(series);
        series = null;
        return;
      }
      if (!series) {
        series = c.lwc.addSeries(
          HistogramSeries,
          {
            priceScaleId: SCALE,
            priceFormat: { type: 'volume' },
            lastValueVisible: false,
            priceLineVisible: false,
          },
          0,
        );
        series.setSeriesOrder(0);
      }
      c.lwc.priceScale(SCALE).applyOptions({ scaleMargins: { top: 1 - s.height / 100, bottom: 0 } });
      setData();
    };
    /** The column under the pointer; the bars before it, which lie over them. */
    const at = (logical: number | null, y: number): number | null => {
      if (!series || logical === null) return null;
      const i = Math.round(logical);
      const top = c.data.bars[i] && series.priceToCoordinate(c.data.bars[i].volume);
      return top !== null && top !== undefined && y >= top ? i : null;
    };
    const off = [
      c.addHitTester({
        order: HIT.volume,
        test: (p) => {
          const i = p.pane === MAIN ? at(p.logical, p.paneY) : null;
          return i === null ? null : { target: 'volume', data: { volume: c.data.bars[i].volume }, title: t('set.volume') };
        },
      }),
      c.events.on('bars', (ch) => {
        if (!series) return;
        const n = c.data.length;
        if (ch.reason !== 'live' || n < count || n - ch.from > 3) return setData();
        for (let i = ch.from; i < n; i++) series.update(point(i), i < count - 1);
        count = n;
      }),
      c.events.on('settings', sync),
      c.events.on('info', sync),
      c.events.on('type', sync),
    ];
    sync();
    return () => {
      off.forEach((f) => f());
      if (series) c.lwc.removeSeries(series);
    };
  }
}
