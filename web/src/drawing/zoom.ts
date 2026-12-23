import type { ChartController } from '../chart/controller';
import type { Pt } from './geometry';
import { session } from './session';

/** The magnifier: a box on the chart becomes the whole view; every step can be taken back. */
export class ZoomTool {
  private readonly steps: Array<() => void> = [];

  constructor(private readonly c: ChartController) {}

  get canGoBack(): boolean {
    return this.steps.length > 0;
  }

  back(): void {
    this.steps.pop()?.();
    session.events.emit('modes', undefined);
  }

  into(pane: string, a: Pt, b: Pt): void {
    const { c } = this;
    const times = c.lwc.timeScale();
    const l0 = c.time.xToLogical(Math.min(a.x, b.x));
    const l1 = c.time.xToLogical(Math.max(a.x, b.x));
    const [lo, hi] = [c.panes.yToPrice(pane, a.y), c.panes.yToPrice(pane, b.y)].sort((u, v) => (u ?? 0) - (v ?? 0));
    if (l0 === null || l1 === null || l1 - l0 < 0.5) return;
    const range = times.getVisibleLogicalRange();
    const auto = c.scales.get(pane).auto !== false;
    const prices = c.scales.api(pane)?.getVisibleRange() ?? null;
    this.steps.push(() => {
      if (range) times.setVisibleLogicalRange(range);
      c.scales.set(pane, { auto });
      if (!auto && prices) c.scales.api(pane)?.setVisibleRange(prices);
    });
    times.setVisibleLogicalRange({ from: l0, to: l1 });
    // On percent scales a fixed range has other units than prices; there only the time is zoomed.
    const { mode } = c.scales.get(pane);
    if (lo !== null && hi !== null && hi > lo && mode !== 'percent' && mode !== 'indexed') {
      c.scales.set(pane, { auto: false });
      c.scales.api(pane)?.setVisibleRange({ from: lo, to: hi });
    }
    session.events.emit('modes', undefined);
  }
}
