import type { ChartController } from '../chart/controller';
import type { ProfileBar } from '../chart/profile/engine';
import { useBarSource } from '../chart/profile/source';
import { t } from '../core/i18n';
import type { VolumeSource } from './context';
import type { Drawing } from './model';

/** A drawing that moved this short a time ago is still being dragged. */
const SETTLE = 250;

/**
 * Bars for the drawings that count volume by price. The fine ones are only asked for once a range
 * stands still: until then the chart's own bars do, or every step of a drag would load others.
 */
export class VolumeBars implements VolumeSource {
  version = 0;
  private used: ReturnType<typeof useBarSource> | null = null;
  private readonly asked = new Map<string, { place: string; at: number }>();
  private timer = 0;

  constructor(
    private readonly c: ChartController,
    /** Better bars are there */
    private readonly changed: () => void,
  ) {}

  /** Only a chart that has such a drawing pays for it. */
  private get source(): ReturnType<typeof useBarSource>['source'] {
    if (!this.used) {
      this.used = useBarSource(this.c);
      this.used.source.onChange(() => this.arrived());
    }
    return this.used.source;
  }

  private arrived(): void {
    this.version++;
    this.changed();
  }

  problem(): string {
    const key = this.source.problem();
    return key && t(key, { symbol: this.c.symbol });
  }

  get({ id, points }: Pick<Drawing, 'id' | 'points'>, from: number, to: number): readonly ProfileBar[] {
    const now = performance.now();
    const place = points.map((p) => p.t).join();
    let last = this.asked.get(id);
    if (!last) {
      if (this.asked.size > 200) this.asked.clear();
      this.asked.set(id, (last = { place, at: -Infinity }));
    } else if (last.place !== place) Object.assign(last, { place, at: now });
    const moving = now - last.at < SETTLE;
    if (moving) {
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.arrived(), SETTLE);
    }
    return this.source.get(from, to, moving ? { tf: this.c.tf } : {}).bars;
  }

  destroy(): void {
    window.clearTimeout(this.timer);
    this.used?.release();
    this.used = null;
  }
}
