import { createTextWatermark, type ITextWatermarkPluginApi, type Time } from 'lightweight-charts';
import { shortSymbol } from '../../core/format';
import type { ChartController } from '../controller';
import type { ChartPlugin } from '../plugins';
import { FONT } from '../theme';

/** Large faint symbol and interval behind the bars. */
export class WatermarkPlugin implements ChartPlugin {
  readonly id = 'watermark';

  attach(c: ChartController): () => void {
    let mark: ITextWatermarkPluginApi<Time> | null = null;
    const sync = (): void => {
      const s = c.settings.get().canvas;
      if (!s.watermark) {
        mark?.detach();
        mark = null;
        return;
      }
      const color = s.watermarkColor || c.palette().watermark;
      const symbol = `${shortSymbol(c.symbol)}, ${c.tf}`;
      const name = c.info?.name ?? '';
      const [large, small] = { both: [symbol, name], symbol: [symbol, ''], name: [name || symbol, ''] }[s.watermarkText] ?? [symbol, name];
      const lines = [
        { text: large, color, fontSize: 56, fontFamily: FONT },
        { text: small, color, fontSize: 24, fontFamily: FONT },
      ];
      if (mark) mark.applyOptions({ lines });
      else mark = createTextWatermark(c.lwc.panes()[0], { horzAlign: 'center', vertAlign: 'center', lines });
    };
    const off = (['symbol', 'tf', 'info', 'settings', 'theme'] as const).map((k) => c.events.on(k, sync));
    sync();
    return () => {
      off.forEach((f) => f());
      mark?.detach();
    };
  }
}
