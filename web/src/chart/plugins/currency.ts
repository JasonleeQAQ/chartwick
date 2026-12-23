import { h, setText, setTip } from '../../ui/dom';
import type { ChartController } from '../controller';
import { openConvertMenu, priceUnit, unitTip } from '../convert/commands';
import { MAIN } from '../panes';
import type { ChartPlugin } from '../plugins';

/** Currency of the prices, on top of the price scale; a click shows them in another. */
export class CurrencyPlugin implements ChartPlugin {
  readonly id = 'currency';

  attach(c: ChartController): () => void {
    // Over the chart: the chart takes no press while the bars of another symbol are still there, and a tool takes every one.
    const el: HTMLButtonElement = h('button', { type: 'button', class: 'currency-label', data: { overChart: '' }, on: { click: () => openConvertMenu(c, el) } });
    c.root.append(el);
    const draw = (): void => {
      const { currency, side } = c.settings.get().scales;
      const r = c.panes.rect(MAIN);
      const mode = c.scales.get().mode ?? 'normal';
      const { text, choice } = priceUnit(c);
      // On a percent scale the numbers are no money.
      el.hidden = !text || currency === 'hidden' || !r || mode === 'percent' || mode === 'indexed';
      el.dataset.show = currency;
      el.disabled = !choice;
      setText(el, text);
      const tip = unitTip(c);
      setTip(el, tip);
      el.setAttribute('aria-label', tip);
      if (!r) return;
      // Beside it stand further axes, each in a unit of its own.
      const more = c.scales.widthOfFurther[side];
      const width = (side === 'right' ? c.root.clientWidth - r.left - r.width : r.left) - (more && more + 1);
      Object.assign(el.style, { left: side === 'right' ? `${r.left + r.width + 1}px` : `${more}px`, width: `${Math.max(0, width - 1)}px` });
    };
    const off = (['info', 'panes', 'settings', 'symbol', 'bars'] as const).map((k) => c.events.on(k, draw));
    draw();
    return () => {
      off.forEach((f) => f());
      el.remove();
    };
  }
}
