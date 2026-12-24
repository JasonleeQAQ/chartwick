import { TrackingModeExitMode } from 'lightweight-charts';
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

type Chosen = (c: ChartController) => Omit<MenuContext, 'x' | 'y' | 'origin'> | null;
const chosen: Chosen[] = [];

/** For the menu key: `fn` tells what is selected on a chart. The first that answers counts; `first`: before the others, as with Delete. */
export function selectedTarget(fn: Chosen, first = false): () => void {
  if (first) chosen.unshift(fn);
  else chosen.push(fn);
  return () => void chosen.splice(chosen.indexOf(fn), 1);
}

/**
 * A finger that rests brings the crosshair, which then follows the next swipe until a tap. When a menu opens for the same
 * finger, that ends with it: the crosshair of a menu that is long closed would lie on the chart, and the legend show an old bar.
 */
function endTracking(c: ChartController): void {
  const mode = (exitMode: TrackingModeExitMode): void => c.lwc.applyOptions({ trackingMode: { exitMode } });
  mode(TrackingModeExitMode.OnTouchEnd);
  const done = (): void => {
    for (const type of ['touchend', 'touchcancel']) window.removeEventListener(type, done);
    // Lightweight Charts hears of it after this.
    setTimeout(() => !c.gone && mode(TrackingModeExitMode.OnNextTap));
  };
  for (const type of ['touchend', 'touchcancel']) window.addEventListener(type, done);
}

/** Right click, long press and the menu key on a chart. */
export function attachChartMenu(c: ChartController): () => void {
  const off = [
    menuTarget(c.root, (p) => {
      if (p.origin !== 'keyboard') {
        if (c.pointer.takesMenu(c.pointer.locate(p.x, p.y))) return 'none';
        if (p.origin === 'touch') endTracking(c);
        return resolveTarget(c, p.x, p.y, p.origin === 'touch');
      }
      for (const fn of chosen) {
        const x = fn(c);
        if (x) return x;
      }
      // With nothing selected it is about the chart; the price is where the crosshair is, or the last one.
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
