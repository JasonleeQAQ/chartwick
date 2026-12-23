import { countUntil } from '../data';
import type { ChartController } from '../controller';
import { intervalSeconds, isIntraday } from '../../core/time';
import type { Session } from '../../net/types';
import { computeProfile, developing, priceRange, type ProfileBar, type ProfileOptions } from './engine';
import { spanOf, type LayerItem } from './layer';
import { calendarOf, minuteOfDay, sessionKey, splitBy, type Calendar, type Period } from './sessions';
import type { BarSource } from './source';
import { computeTpo, toBlocks } from './tpo';

/** Which hours of a day count. Pre-market and after-hours exist for US listings. */
export type Hours = 'all' | 'regular' | 'pre' | 'post' | 'custom';

export interface PeriodConfig {
  kind: 'volume' | 'tpo';
  period: Period | 'auto';
  every: number;
  hours: Hours;
  /** Minutes after midnight, for 'custom'; an end before the start is on the next day */
  start: number;
  end: number;
  /** Rows of a profile, given its lowest and highest price */
  rows(low: number, high: number): ProfileOptions;
  valueArea: number;
  developing: boolean;
  /** Minutes per block, and blocks in the initial balance */
  block: number;
  balance: number;
  split: boolean;
  /** Periods joined to the one before, by the opening time of their first bar */
  merged: readonly number[];
  /** Share of the period's width the fullest row takes, and the edge it begins at */
  width: number;
  side: 'left' | 'right';
}

export interface PeriodResult {
  items: LayerItem[];
  /** Interval the profiles were made from */
  tf: string;
  loading: boolean;
  /** There are bars in the chosen hours, but nothing in them has volume */
  empty?: boolean;
}

/** More profiles than this cannot be told apart on a screen. */
const MOST_ITEMS = 80;

/** Days on intraday charts, months on daily ones, years above. */
export const autoPeriod = (tf: string): Period => (isIntraday(tf) ? 'day' : intervalSeconds(tf) < 7 * 86_400 ? 'month' : 'year');

export function inHours(sec: number, cal: Calendar, h: Pick<PeriodConfig, 'hours' | 'start' | 'end'>): boolean {
  if (h.hours === 'all') return true;
  const m = minuteOfDay(sec, cal);
  if (h.hours === 'custom') return h.start <= h.end ? m >= h.start && m < h.end : m >= h.start || m < h.end;
  // Hours of the New York exchanges; other markets have no such parts.
  if (!cal.zone.startsWith('America/')) return h.hours === 'regular';
  return h.hours === 'pre' ? m < 570 : h.hours === 'post' ? m >= 960 : m >= 570 && m < 960;
}

interface Made {
  stamp: string;
  item: LayerItem;
}

/** Last period that begins at or before a bar; -1 when all are later. */
function lastFrom(list: ReadonlyArray<{ index: number }>, bar: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].index <= bar) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** One profile per period, for the periods on screen. */
export class PeriodProfiles {
  private starts: { first: number; count: number; id: string; list: Array<{ key: number; index: number }> } | null = null;
  private made = new Map<number, Made>();

  constructor(
    private readonly c: ChartController,
    private readonly source: BarSource,
  ) {}

  private keyOf(o: PeriodConfig): (sec: number) => number {
    const cal = calendarOf(this.c.info, this.c.zone());
    const period = o.period === 'auto' ? autoPeriod(this.c.tf) : o.period;
    return (sec) => sessionKey(sec, cal, period, o.every);
  }

  /** Index of the first bar of each period, over all bars of the chart. */
  private periods(o: PeriodConfig): Array<{ key: number; index: number }> {
    const { bars } = this.c.data;
    const cal = calendarOf(this.c.info, this.c.zone());
    const id = `${o.period}|${o.every}|${this.c.tf}|${cal.zone}|${cal.early}|${o.merged.join()}`;
    const first = bars[0]?.srcFrom ?? 0;
    const s = this.starts;
    const known = s && s.id === id && s.first === first && s.count <= bars.length ? s : null;
    const list = known?.list ?? [];
    const key = this.keyOf(o);
    const merged = new Set(o.merged);
    let last = list.at(-1)?.key;
    let raw = list.length > 0 ? key(bars[(known?.count ?? 1) - 1].srcFrom) : NaN;
    for (let i = known?.count ?? 0; i < bars.length; i++) {
      const k = key(bars[i].srcFrom);
      if (k === raw) continue;
      raw = k;
      if (last !== undefined && merged.has(bars[i].srcFrom)) continue;
      list.push({ key: k, index: i });
      last = k;
    }
    this.starts = { first, count: bars.length, id, list };
    return list;
  }

  /** Opening time of the first bar of the period a time is in, and of the one before. */
  startOf(time: number, o: PeriodConfig): { start: number; before: number | null } | null {
    const list = this.periods(o);
    const i = this.c.data.indexAt(time);
    const at = lastFrom(list, i);
    if (at < 0) return null;
    const { bars } = this.c.data;
    return { start: bars[list[at].index].srcFrom, before: at > 0 ? bars[list[at - 1].index].srcFrom : null };
  }

  update(o: PeriodConfig, optionsId: string): PeriodResult {
    const { c } = this;
    const { bars } = c.data;
    const none = { items: [], tf: c.tf, loading: false };
    if (bars.length === 0) return none;
    const all = this.periods(o);
    const vis = c.visibleBars();
    if (vis.to < 0 || vis.from >= bars.length) return none;
    const lastAt = lastFrom(all, vis.to);
    const firstAt = Math.max(0, lastFrom(all, vis.from), lastAt - MOST_ITEMS + 1);
    if (lastAt < 0) return none;
    const shown = all.slice(firstAt, lastAt + 1).map((p, i) => {
      const next = all[firstAt + i + 1];
      const from = bars[p.index].srcFrom;
      return { ...p, from, to: next ? bars[next.index].srcFrom : Infinity };
    });
    const cal = calendarOf(c.info, c.zone());
    const session: Session | undefined = o.hours === 'pre' || o.hours === 'post' ? 'eth' : undefined;
    // Early hours belong to the day although its first bar on the chart opens later.
    const early = session && c.session !== 'eth' ? 6 * 3600 : 0;
    const got = this.source.get(shown[0].from - early, Math.min(shown[shown.length - 1].to - early, 1e11), {
      tf: o.kind === 'tpo' ? blockInterval(o.block, c.tf) : undefined,
      session,
    });
    const items: LayerItem[] = [];
    let some = false;
    for (const s of shown) {
      const a = countUntil(got.bars, s.from - early - 1);
      const b = s.to === Infinity ? got.bars.length : countUntil(got.bars, s.to - early - 1);
      const part = got.bars.slice(a, b);
      const inside = o.hours === 'all' ? part : part.filter((x) => inHours(x.time, cal, o));
      if (inside.length === 0) continue;
      some = true;
      const item = this.item(s, inside, o, `${optionsId}|${got.tf}`);
      if (item) items.push(item);
    }
    if (this.made.size > 500) this.made.clear();
    return { items, tf: got.tf, loading: got.loading, empty: some && items.length === 0 && !got.loading };
  }

  private item(s: { from: number; to: number; index: number }, bars: ProfileBar[], o: PeriodConfig, id: string): LayerItem | null {
    const last = bars[bars.length - 1];
    const range = priceRange(bars);
    const rows = { ...o.rows(range.low, range.high), valueArea: o.valueArea };
    const stamp = `${id}|${bars.length}|${last.time}|${last.close}|${last.volume}|${rows.rowSize ?? ''}|${rows.rows ?? ''}`;
    const old = this.made.get(s.from);
    const shown = this.c.data.bars;
    const next = s.to === Infinity ? shown.length : this.c.data.indexAt(s.to);
    const to = shown[Math.max(s.index, next - 1)].srcFrom;
    if (old?.stamp === stamp) {
      old.item.to = to;
      return old.item;
    }
    const item: LayerItem = {
      id: String(s.from),
      from: s.from,
      to,
      split: o.split,
      box: () => {
        // The newest period grows with every bar.
        const span = spanOf(this.c, s.from, s.to === Infinity ? (this.c.data.last?.srcFrom ?? item.to) : item.to);
        return span && { ...span, side: o.side, fill: o.width };
      },
    };
    if (o.kind === 'tpo') {
      // Every joined session starts its own blocks, so that none reaches over a night.
      const key = this.keyOf({ ...o, merged: [] });
      const blocks = splitBy(bars, key).flatMap((d) => toBlocks(d.bars, o.block));
      const tpo = computeTpo(blocks, { ...rows, balance: o.balance });
      if (tpo) item.tpo = tpo;
    } else {
      const volume = computeProfile(bars, rows);
      if (volume) item.volume = volume;
      if (volume && o.developing) item.developing = developing(bars, rows, intervalSeconds(this.c.tf));
    }
    if (!item.volume && !item.tpo) return null;
    this.made.set(s.from, { stamp, item });
    return item;
  }
}

/** Bars that make up time blocks: 30 minutes from half hours or anything finer that divides them. */
export function blockInterval(minutes: number, tf: string): string {
  const best = minutes % 30 === 0 ? '30m' : minutes % 15 === 0 ? '15m' : minutes % 5 === 0 ? '5m' : '1m';
  const own = intervalSeconds(tf);
  return own < intervalSeconds(best) && (minutes * 60) % own === 0 ? tf : best;
}
