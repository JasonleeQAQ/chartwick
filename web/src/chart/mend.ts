import { intervalSeconds } from '../core/time';
import type { Bar, WSBarMsg } from '../net/types';
import type { ChartController } from './controller';
import { countUntil } from './data';
import { FIRST, MOST, PAGE, RETRY_MS, toBars, type BarLoader, type LoadOptions } from './loader';
import type { ChartPlugin } from './plugins';

/** A chart that stays open lets its oldest bars go once so many came live, and keeps at least so many. */
const LET_GO = 5000;
/** What is held for a drawing goes too when there are so many. */
const HOLD = 4 * LET_GO;
/** Pages of missed bars that are fetched after a break; when more are missing the chart starts over where it is looked at. */
const MISSED = 2;
/** The longest pause between two tries to fill a gap */
const REST_MS = 60_000;
/** Seconds without a bar that are not worth a question: many pass without a trade. */
const LEAST_GAP = 30;

/** What the bars of a chart need when it stays open for days: gaps are filled, and it does not grow for ever. */
export class Mender {
  /** Time of the newest bar before a break whose bars are still missing: live ones may stand behind the hole already. */
  private hole: number | null = null;
  private refill: ReturnType<typeof setTimeout> | undefined;
  /** Bars that came live since the last load */
  private grown = 0;
  private doubted = 0;

  constructor(
    private readonly c: ChartController,
    private readonly loader: BarLoader,
  ) {
    loader.mender = this;
    this.hole = loader.broke;
    if (this.hole !== null) void this.fill();
  }

  /** All bars come anew, or the chart is gone. */
  forget(): void {
    clearTimeout(this.refill);
    this.hole = null;
    this.grown = 0;
  }

  /** A live bar opened after the one at `before`. */
  came(m: WSBarMsg, before: number): void {
    this.grown++;
    this.slim();
    this.gap(before, m.t);
  }

  private gap(before: number, next: number): void {
    if (this.hole === null && before > 0 && next - before > Math.max(1.5 * intervalSeconds(this.c.tf), LEAST_GAP)) this.doubt(before);
  }

  /** With seconds there would be 86,000 more every day, and each change of an indicator would copy them all. */
  private slim(): void {
    const { data, lwc } = this.c;
    if (this.grown < LET_GO || this.loader.paging) return;
    const src = data.allSourceBars();
    let n = Math.min(this.grown, src.length - LET_GO);
    if (src.length < HOLD) for (const t of this.c.held()) if (t >= src[0].time) n = Math.min(n, countUntil(src, t) - 1);
    // Not while somebody looks at them, or near them.
    if (n < LET_GO || (lwc.timeScale().getVisibleLogicalRange()?.from ?? 0) < data.indexAt(src[n].time) + PAGE) return;
    this.grown = 0;
    data.trim(n);
  }

  /** Bars are missing before a live one: nothing was traded, or the server heard nothing of its source meanwhile. Only it can say. */
  private doubt(before: number): void {
    this.hole = before;
    const wait = Math.max(0, this.doubted + REST_MS - Date.now());
    this.doubted = Date.now() + wait;
    clearTimeout(this.refill);
    this.refill = setTimeout(() => void this.fill(), wait);
  }

  /** Fills the gap a lost connection left. */
  async fill(wait = RETRY_MS): Promise<void> {
    const { c, loader } = this;
    clearTimeout(this.refill);
    // Those that are on their way are the newest.
    if (loader.busy) return;
    if (c.data.hasNewer || c.replay) return void (this.hole = null);
    const { signal } = loader;
    const newest = c.data.allSourceBars().at(-1)?.time ?? 0;
    const hole = (this.hole ??= newest);
    const heard = (loader.heard = new Map());
    try {
      let bars: Bar[] = [];
      for (let i = 0; ; i++) {
        const res = await loader.query(i === 0 ? { limit: FIRST } : { before: bars[0].time, limit: MOST });
        // Another break since, which asks for itself
        if (signal.aborted || loader.heard !== heard) return;
        // Meanwhile a date was gone to, or a replay began: today's bars have no place there.
        if (c.data.hasNewer || c.replay) return void (this.hole = loader.heard = null);
        bars = toBars(res).concat(bars);
        if (bars.length === 0 || bars[0].time <= hole) break;
        // Never a hole.
        if (i === MISSED || !res.more || res.t.length === 0) return await loader.load(this.seen());
      }
      this.hole = null;
      const had = c.data.allSourceBars();
      const n = had.length;
      const end = bars.at(-1)?.time ?? hole;
      // Live ones that the server does not have yet stay; what came since the question is heard again.
      const live = had.slice(countUntil(had, end), countUntil(had, newest));
      c.data.append(bars.concat(live));
      this.grown += Math.max(0, c.data.allSourceBars().length - n);
      loader.hearAgain();
      if (live.length > 0) this.gap(end, live[0].time);
    } catch {
      if (signal.aborted || loader.heard !== heard) return;
      // Live bars continue; what is missing before them is asked for again.
      loader.heard = null;
      this.refill = setTimeout(() => void this.fill(Math.min(wait * 2, REST_MS)), wait);
    }
  }

  /** What brings the chart back to where it is looked at: the times, or with the newest bar in sight only the zoom. */
  private seen(): LoadOptions {
    const range = this.c.atLatest ? null : this.c.visibleTimeRange();
    return range ? { range } : { keepSpacing: true };
  }
}

export class MendPlugin implements ChartPlugin {
  readonly id = 'mend';
  attach(c: ChartController): () => void {
    const mender = new Mender(c, c.loader);
    return () => mender.forget();
  }
}
