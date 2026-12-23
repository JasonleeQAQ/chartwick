import type { ChartController } from '../chart/controller';
import { perFrame } from '../core/scheduler';
import type { LayoutSync } from './model';

/** Passes the scroll position of the chart the user moves on to the other charts of a layout. */
export class ViewSync {
  /** The chart the user moves; only its changes are passed on. */
  lead: ChartController | null = null;
  private readonly moving = new Map<ChartController, (() => Promise<void>) | null>();

  constructor(
    private readonly all: () => ChartController[],
    private readonly sync: () => LayoutSync,
  ) {}

  readonly follow = perFrame((c: ChartController) => {
    const { time, range } = this.sync();
    if (!time && !range) return;
    const view = c.visibleTimeRange();
    if (!view) return;
    const latest = c.atLatest;
    for (const other of this.all()) {
      if (other === c || other.data.length === 0) continue;
      if (range) this.move(other, () => other.setVisibleTimeRange(view.from, view.to, true));
      else if (latest) this.move(other, async () => other.lwc.timeScale().scrollToRealTime());
      else this.move(other, () => other.goTo((view.from + view.to) / 2));
    }
  });

  /** One move at a time per chart; of those that come meanwhile only the newest counts. */
  private move(c: ChartController, job: () => Promise<void>): void {
    if (this.moving.has(c)) {
      this.moving.set(c, job);
      return;
    }
    this.moving.set(c, null);
    void job()
      .catch(() => undefined)
      .finally(() => {
        const next = this.moving.get(c);
        this.moving.delete(c);
        if (next && this.all().includes(c)) this.move(c, next);
      });
  }
}
