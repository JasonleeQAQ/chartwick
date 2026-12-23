import type { ChartController } from '../../chart/controller';
import type { ChartPlugin } from '../../chart/plugins';
import { Disposer } from '../../core/events';
import { prefs } from '../../core/store';

/** Whether charts show the trades of the portfolios; off until it is asked for */
export const MARKS = 'portfolio.marks';

/** Fetches the marks of the portfolios with the first chart that is to show them. */
export class MarksLoader implements ChartPlugin {
  readonly id = 'portfolio-marks';
  /** For tests */
  list: () => ReadonlyArray<{ x: number; y: number }> = () => [];

  attach(c: ChartController): () => void {
    const off = new Disposer();
    let marks: (() => void) | null = null;
    let wanted = false;
    const look = (): void => {
      const on = prefs.get<unknown>(MARKS, false) === true;
      if (on === wanted) return;
      wanted = on;
      marks?.();
      marks = null;
      this.list = () => [];
      if (!on) return;
      void import('./marks').then((m) => {
        if (!wanted || marks) return;
        const shown = new m.TradeMarks(c);
        this.list = () => shown.list();
        marks = () => shown.destroy();
      });
    };
    off.add(prefs.on(MARKS, look), () => {
      wanted = false;
      marks?.();
      marks = null;
    });
    look();
    return () => off.dispose();
  }
}
