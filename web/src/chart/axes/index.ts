import type { ISeriesPrimitive, Time } from 'lightweight-charts';
import { Disposer } from '../../core/events';
import type { ChartController } from '../controller';
import { MAIN } from '../panes';
import type { ChartPlugin } from '../plugins';
import './axes.css';
import { Strip } from './strip';

/**
 * Axes besides the two that Lightweight Charts draws. Their scales are hidden ones of the library,
 * which keeps their range and draws what is on them; only the numbers are ours, on a canvas in room
 * that its own axis leaves (`minimumWidth`). A chart without them pays nothing: they are painted
 * after its frames only while there are any.
 */
export class AxesPlugin implements ChartPlugin {
  readonly id = 'axes';
  strips: Strip[] = [];

  attach(c: ChartController): () => void {
    const off = new Disposer();
    this.strips = [new Strip(c, 'left'), new Strip(c, 'right')];
    let gone = false;
    let queued = false;
    let detach: (() => void) | null = null;
    const paint = (): void => {
      queued = false;
      if (gone) return;
      const all = c.scales.furthers();
      if (all.length === 0) {
        detach?.();
        detach = null;
      } else detach ??= c.panes.attachPrimitive(MAIN, prim);
      for (const s of this.strips) s.draw(all);
      cross();
    };
    /** After the library's frame, in which the scales get their ranges, and before the browser shows it. */
    const soon = (): void => {
      if (queued) return;
      queued = true;
      queueMicrotask(paint);
    };
    const prim: ISeriesPrimitive<Time> = { updateAllViews: soon };
    const cross = (): void => {
      const x = c.crosshair;
      for (const s of this.strips) s.crosshair(x ? x.pane : null, x?.y ?? 0);
    };
    off.add(
      ...(['panes', 'settings', 'theme', 'bars', 'type'] as const).map((k) => c.events.on(k, () => (detach || c.scales.furthers().length > 0) && soon())),
      c.events.on('crosshair', () => detach && cross()),
      () => {
        gone = true;
        detach?.();
        for (const s of this.strips) s.destroy();
      },
    );
    soon();
    return () => off.dispose();
  }
}
