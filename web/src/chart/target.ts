import { commands } from '../core/commands';
import type { MenuContext } from '../core/contextmenu';
import { menuTarget } from '../ui/contextmenu';
import type { ChartController } from './controller';
import { MAIN } from './panes';

/**
 * What lies under a point of the chart, as a menu context. The order is fixed: axes, then
 * whatever a hit tester finds (drawings, lines, indicators, bars), then the empty pane.
 */
export function resolveTarget(c: ChartController, clientX: number, clientY: number, touch = false): Omit<MenuContext, 'x' | 'y' | 'origin'> {
  const p = { ...c.pointer.locate(clientX, clientY), touch };
  const base = {
    chart: c,
    pane: p.pane,
    price: p.price === null ? undefined : p.pane === MAIN ? c.roundToTick(p.price) : p.price,
    time: p.time ?? undefined,
  };
  if (p.area === 'timeAxis') return { ...base, target: 'chart.timeAxis' };
  if (p.area === 'priceAxis') {
    const scale = c.scales.at(p.pane, p.side);
    if (!c.scales.isSecond(scale)) return { ...base, target: 'chart.priceAxis', data: { side: p.side, scale } };
    return { ...base, target: 'chart.priceAxis', price: c.scales.priceAt(scale, p.paneY) ?? undefined, data: { side: p.side, scale } };
  }
  const hit = c.hitTest(p);
  if (hit) {
    const { target, ids, data, title } = hit;
    return { ...base, target, ids, data, title };
  }
  return { ...base, target: p.pane === MAIN ? 'chart.empty' : 'chart.pane' };
}

/** Is a price of this menu one of the chart's own symbol? A second or further scale has the numbers of something else. */
export function onMainScale(x: MenuContext): boolean {
  const { scale } = (x.target === 'chart.priceAxis' ? (x.data ?? {}) : {}) as { scale?: string };
  return !scale || x.chart?.scales.paneOf(scale) === scale;
}

/** Right click, long press and the menu key on a chart. */
export function attachChartMenu(c: ChartController): () => void {
  const off = [
    menuTarget(c.root, (p) => {
      if (p.origin !== 'keyboard') {
        if (c.pointer.takesMenu(c.pointer.locate(p.x, p.y))) return 'none';
        return resolveTarget(c, p.x, p.y, p.origin === 'touch');
      }
      // From the keyboard the menu is about the chart; the price is where the crosshair is, or the last one.
      const price = c.crosshair?.price ?? c.lastClose;
      return {
        target: 'chart.empty',
        chart: c,
        pane: MAIN,
        price: price === undefined ? undefined : c.roundToTick(price),
        time: c.crosshair?.time,
      };
    }),
    c.pointer.use({ hover: (p) => (p && c.hitTest(p)?.cursor) || null }, { order: 1000 }),
    c.events.on('dblclick', (p) => {
      const hit = c.hitTest(p);
      if (!hit?.open) return;
      void commands.run(hit.open, { chart: c, pane: p.pane, ids: hit.ids, price: p.price ?? undefined, ...(hit.data as object | undefined) });
    }),
  ];
  return () => off.forEach((f) => f());
}
