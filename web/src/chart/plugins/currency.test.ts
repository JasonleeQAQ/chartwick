// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { Emitter } from '../../core/events';
import { closeAllOverlays } from '../../ui/overlay';
import type { ChartController } from '../controller';
import { registerConvert } from '../convert/commands';
import { PointerRouter } from '../pointer';
import { CurrencyPlugin } from './currency';

afterEach(closeAllOverlays);

/** A chart whose name is there and whose bars are still on their way, as for a moment after each change of the symbol. */
function late(): ChartController {
  const root = document.body.appendChild(document.createElement('div'));
  return {
    root,
    symbol: 'US:AAPL',
    info: { symbol: 'US:AAPL', currency: 'USD' },
    stale: true,
    events: new Emitter(),
    settings: { get: () => ({ scales: { currency: 'always', side: 'right' }, canvas: { color: '#123456' } }) },
    scales: { get: () => ({}), widthOfFurther: { left: 0, right: 0 } },
    panes: { rect: () => ({ left: 0, top: 0, width: 500, height: 300 }), rects: () => [] },
  } as unknown as ChartController;
}

it('opens its menu also while the bars are on their way, when the chart itself takes nothing', () => {
  const off = registerConvert();
  const c = late();
  const router = new PointerRouter(c, c.root);
  const down = vi.fn(() => true);
  router.use({ down });
  new CurrencyPlugin().attach(c);
  const label = c.root.querySelector<HTMLElement>('.currency-label');
  expect(label?.textContent).toBe('USD');
  label?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  label?.click();
  expect(document.querySelectorAll('.menu-pop [data-item="chart.currency"]').length).toBeGreaterThan(3);
  expect(down, 'nor does a tool take the press').not.toHaveBeenCalled();
  router.destroy();
  off();
});
