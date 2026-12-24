import { countUntil } from '../data';
import type { ChartController } from '../controller';
import { intervalSeconds, isIntraday } from '../../core/time';
import { grain, runsOf, type OwnSession } from './day-sessions';
import type { Session } from '../../net/types';
import { computeProfile, developing, priceRange, type ProfileBar, type ProfileOptions } from './engine';
import { spanOf, type LayerItem, type PeriodItem } from './layer';
import { calendarOf, sessionKey, type Calendar, type Period } from './sessions';
import { minuteOfDay, splitBy } from './split';
import type { BarSource } from './source';
import { computeTpo, toBlocks, type Tpo } from './tpo';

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
  /** Sessions of one's own instead of `hours`: a profile for each, or all in one */
  parts?: 'apart' | 'together';
  sessions?: readonly OwnSession[];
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
  items: PeriodItem[];
  /** There were bars in the chosen hours */
  some: boolean;
}

/** A period on screen; `end` is the number of the next one. */
interface Shown {
  key: number;
  end: number;
  index: number;
  from: number;
  to: number;
}

const DAY = 86_400;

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

  /** Opening time of the first bar of the period a time is in, of the one before and of the one after. */
  startOf(time: number, o: PeriodConfig): { start: number; before: number | null; next: number } | null {
    const list = this.periods(o);
    const i = this.c.data.indexAt(time);
    const at = lastFrom(list, i);
    if (at < 0) return null;
    const { bars } = this.c.data;
    const from = (n: number): number => bars[list[n].index].srcFrom;
    return { start: from(at), before: at > 0 ? from(at - 1) : null, next: at + 1 < list.length ? from(at + 1) : Infinity };
  }

  /** Is another period joined to the one of a profile? */
  isJoined(item: LayerItem, o: PeriodConfig): boolean {
    const p = item.period;
    const s = p ? this.startOf(p.from, o) : null;
    return p !== undefined && s !== null && o.merged.some((t) => t > p.from && t < s.next);
  }

  /** Numbers of periods, as if none were joined */
  keys(o: PeriodConfig): (sec: number) => number {
    return this.keyOf({ ...o, merged: [] });
  }

  /** Number of the last period with bars before the one with this number */
  before(key: number, o: PeriodConfig): number | null {
    return this.periods({ ...o, merged: [] }).filter((p) => p.key < key).at(-1)?.key ?? null;
  }

  /** The hours whose bars a profile is made of, where they are not those of the chart */
  private hours(o: PeriodConfig): Session | undefined {
    if (o.parts) return this.c.info?.sessions?.includes('eth') ? 'eth' : undefined;
    return o.hours === 'pre' || o.hours === 'post' ? 'eth' : undefined;
  }

  session(o: PeriodConfig): Session | undefined {
    return this.hours(o) ?? this.c.session;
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
    const shown = all.slice(firstAt, lastAt + 1).map((p, i): Shown => {
      const next = all[firstAt + i + 1];
      return { ...p, end: next?.key ?? Infinity, from: bars[p.index].srcFrom, to: next ? bars[next.index].srcFrom : Infinity };
    });
    const cal = calendarOf(c.info, c.zone());
    const own = o.parts ? (o.sessions ?? []) : [];
    const session = this.hours(o);
    // Early hours belong to the day although its first bar on the chart opens later; a session may begin on
    // the evening before and end on the day after.
    const early = own.length > 0 ? DAY : session && c.session !== 'eth' ? 6 * 3600 : 0;
    const after = own.length > 0 ? DAY : -early;
    const got = this.source.get(shown[0].from - early, Math.min(shown[shown.length - 1].to + after, 1e11), {
      tf: o.kind === 'tpo' ? blockInterval(own.length > 0 ? grain(own, o.block, shown[0].from) : o.block, c.tf) : undefined,
      session,
    });
    // Rows that follow the zoom or the tick change without an option.
    const id = `${optionsId}|${got.tf}|${JSON.stringify(o.rows(0, 1))}|${cal.zone}|${cal.early}`;
    const items: LayerItem[] = [];
    let some = false;
    for (const s of shown) {
      const a = countUntil(got.bars, s.from - early - 1);
      const b = s.to === Infinity ? got.bars.length : countUntil(got.bars, s.to + after - 1);
      if (b <= a) continue;
      const last = got.bars[b - 1];
      const stamp = `${id}|${b - a}|${got.bars[a].time}|${last.time}|${last.high}|${last.low}|${last.close}|${last.volume}|${s.end}`;
      let made = this.made.get(s.from);
      if (made?.stamp !== stamp) {
        made = { stamp, ...this.make(s, got.bars.slice(a, b), o, cal, own) };
        this.made.set(s.from, made);
      }
      const next = s.to === Infinity ? bars.length : c.data.indexAt(s.to);
      const to = bars[Math.max(s.index, next - 1)].srcFrom;
      for (const item of made.items) {
        item.period.to = to;
        if (item.session === undefined) item.to = to;
        items.push(item);
      }
      some ||= made.some;
    }
    if (this.made.size > 500) this.made.clear();
    return { items, tf: got.tf, loading: got.loading, empty: some && items.length === 0 && !got.loading };
  }

  private make(s: Shown, bars: ProfileBar[], o: PeriodConfig, cal: Calendar, own: readonly OwnSession[]): Omit<Made, 'stamp'> {
    if (own.length > 0) return this.ofSessions(s, bars, o, own);
    const inside = o.hours === 'all' ? bars : bars.filter((x) => inHours(x.time, cal, o));
    if (inside.length === 0) return { items: [], some: false };
    const item = this.item(s, inside, o);
    if (o.kind === 'tpo') {
      // Every joined session starts its own blocks, so that none reaches over a night.
      const key = this.keyOf({ ...o, merged: [] });
      const tpo = this.tpo(splitBy(inside, key).flatMap((d) => toBlocks(d.bars, o.block)), o);
      if (tpo) item.tpo = tpo;
    } else {
      const rows = this.rows(inside, o);
      const volume = computeProfile(inside, rows);
      if (volume) item.volume = volume;
      if (volume && o.developing) item.developing = developing(inside, rows, intervalSeconds(this.c.tf));
    }
    return { items: item.volume || item.tpo ? [item] : [], some: true };
  }

  private rows(bars: readonly ProfileBar[], o: PeriodConfig): ProfileOptions {
    const range = priceRange(bars);
    return { ...o.rows(range.low, range.high), valueArea: o.valueArea };
  }

  private tpo(blocks: readonly ProfileBar[], o: PeriodConfig): Tpo | null {
    return blocks.length === 0 ? null : computeTpo(blocks, { ...this.rows(blocks, o), balance: o.balance });
  }

  /** The profiles of the sessions that open in a period, each with its own rows. */
  private ofSessions(s: Shown, bars: ProfileBar[], o: PeriodConfig, own: readonly OwnSession[]): Omit<Made, 'stamp'> {
    const together = o.parts === 'together';
    const runs = runsOf(bars, own, this.keyOf({ ...o, merged: [] }), together).filter((r) => r.key >= s.key && r.key < s.end);
    const items: PeriodItem[] = [];
    for (const part of together ? [-1] : own.keys()) {
      const mine = together ? runs : runs.filter((r) => r.part === part);
      const blocks = mine.map((r) => toBlocks(r.bars, o.block));
      const tpo = this.tpo(blocks.flat(), o);
      if (!tpo) continue;
      const days = new Set(mine.map((r) => r.key)).size;
      const item = this.item(s, mine.flatMap((r) => r.bars), o);
      item.tpo = tpo;
      if (together) item.blockColors = blocks.flatMap((l, i) => l.map(() => own[mine[i].part].color));
      else {
        const { index, name, color } = own[part];
        Object.assign(item, { id: `${s.from}:${index}`, from: tpo.from, to: mine[mine.length - 1].bars.at(-1)?.time ?? tpo.to, session: { index, name, color } });
        item.box = () => this.place(items, item, days > 1 || o.every > 1);
      }
      items.push(item);
    }
    items.sort((a, b) => a.from - b.from);
    return { items, some: runs.length > 0 };
  }

  private span(item: PeriodItem): { left: number; right: number } | null {
    const { from, to } = item.period;
    return spanOf(this.c, from, item.period.open ? (this.c.data.last?.srcFrom ?? to) : to);
  }

  /**
   * Where the profile of a session stands: from its opening to that of the next one. Where these cannot be told
   * apart on the time axis (several days, hours the chart does not show) they share the width of the period.
   */
  private place(items: readonly PeriodItem[], item: PeriodItem, days: boolean): ReturnType<LayerItem['box']> {
    const span = this.span(item);
    if (!span) return null;
    const n = items.indexOf(item);
    const { bars } = this.c.data;
    const opens = items.map((x) => {
      const i = this.c.data.indexAt(x.from);
      return i >= 0 && bars[i].srcTo >= x.from ? i : i + 1;
    });
    const apart = !days && opens.every((x, i) => i === 0 || x > opens[i - 1]);
    const at = (i: number): number => {
      if (i === items.length) return span.right;
      if (apart) return Math.max(span.left, Math.min(span.right, this.c.time.logicalToX(opens[i] - 0.5) ?? span.left));
      return span.left + ((span.right - span.left) * i) / items.length;
    };
    return { left: at(n), right: at(n + 1), side: 'left' };
  }

  private item(s: Shown, bars: readonly ProfileBar[], o: PeriodConfig): PeriodItem {
    const to = bars[bars.length - 1].time;
    const item: PeriodItem = {
      id: String(s.from),
      from: s.from,
      to,
      period: { from: s.from, to, open: s.to === Infinity },
      split: o.split,
      box: () => {
        const span = this.span(item);
        return span && { ...span, side: o.side, fill: o.width };
      },
    };
    return item;
  }
}

/** Bars that make up time blocks: 30 minutes from half hours or anything finer that divides them. */
export function blockInterval(minutes: number, tf: string): string {
  const best = minutes % 30 === 0 ? '30m' : minutes % 15 === 0 ? '15m' : minutes % 5 === 0 ? '5m' : '1m';
  const own = intervalSeconds(tf);
  return own < intervalSeconds(best) && (minutes * 60) % own === 0 ? tf : best;
}
