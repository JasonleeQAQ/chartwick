import { t } from '../../core/i18n';
import { h, setText } from '../../ui/dom';
import type { ChartController } from '../controller';
import { openConvertMenu, priceUnit } from '../convert/commands';
import { MAIN } from '../panes';
import type { ChartPlugin } from '../plugins';

/** Currency of the prices, on top of the price scale; a click shows them in another. */
export class CurrencyPlugin implements ChartPlugin {
  readonly id = 'currency';

  attach(c: ChartController): () => void {
    const el: HTMLButtonElement = h('button', { type: 'button', class: 'currency-label', on: { click: () => openConvertMenu(c, el) } });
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
      el.setAttribute('aria-label', choice ? t('convert.label', { unit: text }) : text);
      if (!r) return;
      const width = side === 'right' ? c.root.clientWidth - r.left - r.width : r.left;
      Object.assign(el.style, { left: side === 'right' ? `${r.left + r.width + 1}px` : '0', width: `${Math.max(0, width - 1)}px` });
    };
    const off = (['info', 'panes', 'settings', 'symbol', 'bars'] as const).map((k) => c.events.on(k, draw));
    draw();
    return () => {
      off.forEach((f) => f());
      el.remove();
    };
  }
}
