import type { ChartController } from '../chart/controller';
import type { Unsub } from '../core/events';

const frame = (fn: () => void): void => void requestAnimationFrame(fn);

/**
 * Whether a chart shows the bars of its symbol, on a scale made for them. Until then no price has a place on it, and what
 * is put there by a key would be lost.
 */
export class Arrival {
  /** New bars are there, but the chart has not been drawn with them yet: the scale is that of the symbol before. */
  private fresh = false;
  private waiting: Array<{ symbol: string; then(): void; lost(symbol: string): void }> = [];
  private readonly off: Unsub[];

  constructor(private readonly c: ChartController) {
    this.off = [
      c.events.on('bars', ({ reason }) => {
        if (reason !== 'load') return;
        this.fresh = true;
        frame(() =>
          frame(() => {
            this.fresh = false;
            this.look();
          }),
        );
      }),
      c.events.on('status', ({ state }) => {
        if (state === 'loading') this.give((w) => w.symbol !== c.symbol);
        else if (state === 'error' || c.data.length === 0) this.give(() => true);
      }),
    ];
  }

  get here(): boolean {
    return !this.c.gone && !this.c.stale && !this.fresh && this.c.data.length > 0;
  }

  /** Calls `then` when the chart stands: at once if it does. `lost` when it shows another symbol first, or no bars come. */
  when(then: () => void, lost: (symbol: string) => void): void {
    if (this.here) then();
    else this.waiting.push({ symbol: this.c.symbol, then, lost });
  }

  private look(): void {
    if (!this.here) return;
    const { waiting } = this;
    this.waiting = [];
    waiting.forEach((w) => w.then());
  }

  private give(which: (w: { symbol: string }) => boolean): void {
    const gone = this.waiting.filter(which);
    this.waiting = this.waiting.filter((w) => !gone.includes(w));
    gone.forEach((w) => w.lost(w.symbol));
  }

  destroy(): void {
    this.off.forEach((f) => f());
    this.give(() => true);
  }
}
