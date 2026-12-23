import type { ChartController } from '../controller';
import type { ChartPlugin } from '../plugins';

/** Pixels of a wheel step, whatever unit the browser counts in. */
const pixels = (d: number, mode: number): number => d * (mode === 1 ? 33 : mode === 2 ? 300 : 1);

/** A view zoomed by a factor around one bar. */
export function zoomAround(r: { from: number; to: number }, at: number, factor: number): { from: number; to: number } {
  return { from: at - (at - r.from) * factor, to: at + (r.to - at) * factor };
}

/** Shift + wheel scrolls, Ctrl + wheel (and pinching a touchpad) zooms around the cursor. The plain wheel is the library's. */
export class WheelPlugin implements ChartPlugin {
  readonly id = 'wheel';

  attach(c: ChartController): () => void {
    const onWheel = (ev: WheelEvent): void => {
      const around = ev.ctrlKey || ev.metaKey;
      if (!around && !ev.shiftKey) return;
      const p = c.pointer.locate(ev.clientX, ev.clientY);
      if (p.area === 'priceAxis') return;
      // Otherwise the browser zooms the page.
      ev.preventDefault();
      ev.stopPropagation();
      const ts = c.lwc.timeScale();
      const r = ts.getVisibleLogicalRange();
      if (!r) return;
      // With Shift some browsers already report the step as horizontal.
      const step = pixels(ev.deltaY || ev.deltaX, ev.deltaMode);
      if (around) {
        if (p.logical === null) return;
        const factor = Math.exp(Math.max(-120, Math.min(120, step)) * 0.0022);
        const next = zoomAround(r, p.logical, factor);
        if (next.to - next.from >= 3) ts.setVisibleLogicalRange(next);
        return;
      }
      const by = (step / 100) * Math.max(1, (r.to - r.from) * 0.08);
      ts.setVisibleLogicalRange({ from: r.from + by, to: r.to + by });
    };
    c.root.addEventListener('wheel', onWheel, { capture: true, passive: false });
    return () => c.root.removeEventListener('wheel', onWheel, { capture: true });
  }
}
