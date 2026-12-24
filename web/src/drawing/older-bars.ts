import type { ChartController } from '../chart/controller';
import type { OlderBars } from './context';

/** Most bars fetched for the sake of a drawing: 5 minutes of half a year, hours of five */
const MOST = 10_000;
/** Milliseconds until it is tried again after no answer */
const REST = 30_000;

/** Brings the bars a drawing counts from, when it is in sight and they are not loaded: a drawing asks while its shapes are made. */
export class DrawingHistory implements OlderBars {
  private want = Infinity;
  private busy = false;
  private rest = 0;
  private chart = '';

  constructor(private readonly c: ChartController) {}

  back(t: number): 'there' | 'coming' | 'far' {
    const { data, time } = this.c;
    const first = data.allSourceBars()[0]?.time;
    if (first === undefined || t >= first) return 'there';
    const at = time.timeToLogical(t) ?? -Infinity;
    // Inside the bar before the first there may have been no other: a week begins before the day a share was first traded.
    if (at > -1) return data.more ? this.fetching(t) : 'there';
    // Short intervals go back some weeks only, also when all of them are loaded.
    if (!data.more || at < -MOST) return 'far';
    return this.fetching(t);
  }

  private fetching(t: number): 'coming' {
    const { symbol, tf } = this.c;
    const chart = `${symbol} ${tf}`;
    if (chart !== this.chart) [this.chart, this.want, this.rest] = [chart, Infinity, 0];
    this.want = Math.min(this.want, t);
    if (!this.busy && Date.now() > this.rest) {
      this.busy = true;
      // After all the others of this frame have said what they need.
      setTimeout(() => void this.fetch(), 0);
    }
    return 'coming';
  }

  private async fetch(): Promise<void> {
    const { chart } = this;
    const got = await this.c.reach(this.want);
    this.busy = false;
    if (this.chart === chart && !got) this.rest = Date.now() + REST;
  }
}
