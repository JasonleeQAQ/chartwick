import type { IPrimitivePaneRenderer, ISeriesPrimitive, Time } from 'lightweight-charts';
import { formatDate, intervalSeconds, isIntraday, zoneOffset, type Zone } from '../../core/time';
import { h } from '../../ui/dom';
import { openPopover } from '../../ui/popover';
import type { ChartController } from '../controller';
import { MAIN } from '../panes';
import type { ChartPlugin } from '../plugins';
import type { PointerInfo } from '../pointer';
import { FONT } from '../theme';
import './events.css';
import { t } from '../../core/i18n';
import './messages';
import { eventSources, type ChartEvent, type EventBatch } from './source';

const DAY = 86_400;
const R = 8;

/** Midnight that begins a date in a zone, in unix seconds; NaN for what is no date. */
export function dateStart(date: string, zone: Zone): number {
  const wall = Date.parse(`${date}T00:00:00Z`) / 1000;
  if (!Number.isFinite(wall)) return NaN;
  const guess = wall - zoneOffset(zone, wall);
  return wall - zoneOffset(zone, guess);
}

/**
 * Where a date is among the bars: the first bar of that day, for weeks and months the bar that
 * holds it, for a holiday the next bar. After the last bar it counts on; null when it is before the
 * first bar, or in the future of an intraday chart, whose nights have no width.
 */
export function placeOf(times: readonly number[], start: number, tf: string): number | null {
  const n = times.length;
  if (n === 0 || !Number.isFinite(start)) return null;
  let [lo, hi] = [0, n];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < start) lo = mid + 1;
    else hi = mid;
  }
  const step = intervalSeconds(tf);
  if (lo < n && (step <= DAY || times[lo] < start + DAY)) return lo === 0 && times[0] >= start + Math.max(step, DAY) ? null : lo;
  if (step > DAY && lo > 0 && start < times[lo - 1] + step) return lo - 1;
  if (lo < n) return lo === 0 ? null : lo;
  if (step < DAY) return null;
  let ahead = 0;
  if (step === DAY) {
    // Whole days after the last bar without weekends.
    for (let s = times[n - 1] + DAY; s < start + DAY && ahead < 400; s += DAY) if (![0, 6].includes(new Date(s * 1000).getUTCDay())) ahead++;
  } else ahead = Math.ceil((start - times[n - 1]) / step);
  return n - 1 + ahead;
}

/** Where a minute is among the bars of an intraday chart: the bar it falls into, or the next one after a night. */
export function placeAt(times: readonly number[], at: number, tf: string): number | null {
  const n = times.length;
  let [lo, hi] = [0, n];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= at) lo = mid + 1;
    else hi = mid;
  }
  if (lo === 0) return null;
  const step = intervalSeconds(tf);
  if (at < times[lo - 1] + step) return lo - 1;
  // Behind the last bar the axis counts on without nights.
  return lo < n ? lo : n - 1 + Math.floor((at - times[n - 1]) / step);
}

export interface Mark {
  at: number;
  events: ChartEvent[];
}

/** Events on one bar share a place and stand on top of each other, newest kind first. */
export function groupMarks(events: readonly ChartEvent[], place: (e: ChartEvent) => number | null): Mark[] {
  const by = new Map<number, ChartEvent[]>();
  for (const e of events) {
    const at = place(e);
    if (at === null) continue;
    const list = by.get(at);
    if (list) list.push(e);
    else by.set(at, [e]);
  }
  return Array.from(by, ([at, list]) => ({ at, events: list })).sort((a, b) => a.at - b.at);
}

/** Events of a kind that asks for it become one on each bar, in the place of the first. */
export function joinMarks(marks: readonly Mark[], join: (kind: string) => ((events: ChartEvent[]) => ChartEvent) | undefined): Mark[] {
  return marks.map((m) => {
    const kinds = Array.from(new Set(m.events.map((e) => e.kind)));
    if (kinds.length === m.events.length) return m;
    return {
      at: m.at,
      events: kinds.flatMap((kind) => {
        const own = m.events.filter((e) => e.kind === kind);
        const one = own.length > 1 ? join(kind) : undefined;
        return one ? [one(own)] : own;
      }),
    };
  });
}

/** The day an event is on, for the exchange. That of a future begins at 18:00 the evening before. */
export const startOf = (e: Pick<ChartEvent, 'kind' | 'date' | 'at'>, zone: Zone, tf: string): number =>
  dateStart(e.at === undefined ? e.date : formatDate(e.at, { zone }), zone) - (e.kind === 'roll' && isIntraday(tf) ? 6 * 3600 : 0);

/** Letters above the time axis: earnings, dividends, splits and whatever other sources add. */
export class EventMarksPlugin implements ChartPlugin {
  readonly id = 'event-marks';
  /** 'unavailable' when a source did not answer and nothing else came */
  status: EventBatch['status'] = 'none';
  /** What the sources that answered do not tell of */
  lacks(): string[] {
    return Array.from(this.batches.values()).flatMap((b) => b.lacks ?? []);
  }

  private c: ChartController | null = null;
  private batches = new Map<string, EventBatch>();
  private marks: Mark[] = [];

  attach(c: ChartController): () => void {
    this.c = c;
    let abort = new AbortController();
    let update: (() => void) | null = null;
    let count = -1;

    const build = (): void => {
      const zone = c.info?.timezone ?? c.zone();
      const times = c.data.bars.map((b) => b.srcFrom);
      count = times.length;
      const exact = isIntraday(c.tf);
      const joins = new Map(eventSources.list().map((s) => [s.id, s.join?.bind(s)]));
      this.marks = joinMarks(
        groupMarks(this.shown(), (e) => (exact && e.at !== undefined ? placeAt(times, e.at, c.tf) : placeOf(times, startOf(e, zone, c.tf), c.tf))),
        (kind) => joins.get(kind),
      );
      update?.();
    };
    const asked = new Set<string>();
    /** What is switched on and was not asked for yet */
    const more = (): void => {
      const { signal } = abort;
      const { events } = c.settings.get();
      if (!events.marks) return;
      for (const s of eventSources.list()) {
        if (asked.has(s.id) || s.wanted?.(events) === false) continue;
        asked.add(s.id);
        void s
          .load(c.symbol, signal)
          .catch((): EventBatch => ({ status: 'unavailable', events: [] }))
          .then((b) => {
            if (signal.aborted) return;
            this.batches.set(s.id, b);
            const all = Array.from(this.batches.values());
            this.status = all.some((x) => x.status === 'ok') ? 'ok' : all.some((x) => x.status === 'unavailable') ? 'unavailable' : 'none';
            build();
            if (b.again === undefined) return;
            const timer = setTimeout(() => {
              asked.delete(s.id);
              more();
            }, b.again);
            signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
          });
      }
    };
    const load = (): void => {
      abort.abort();
      abort = new AbortController();
      asked.clear();
      this.batches.clear();
      this.status = 'none';
      build();
      more();
    };

    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => {
        if (this.marks.length === 0) return;
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          const line = c.settings.get().events.earningsLine;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = `600 10px ${FONT}`;
          for (const m of this.marks) {
            const x = c.time.logicalToX(m.at);
            if (x === null || x < -R || x > mediaSize.width + R) continue;
            m.events.forEach((e, k) => {
              const y = mediaSize.height - R - 4 - k * (R * 2 + 2);
              if (line && e.kind === 'earnings') {
                ctx.globalAlpha = 0.5;
                ctx.strokeStyle = e.color;
                ctx.setLineDash([3, 3]);
                ctx.beginPath();
                ctx.moveTo(x, 0);
                ctx.lineTo(x, y - R);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.globalAlpha = 1;
              }
              ctx.beginPath();
              ctx.arc(x, y, R, 0, Math.PI * 2);
              ctx.fillStyle = e.expected ? c.palette().bg : e.color;
              ctx.fill();
              ctx.lineWidth = 1.5;
              ctx.strokeStyle = e.color;
              ctx.stroke();
              ctx.fillStyle = e.expected ? e.color : '#ffffff';
              ctx.fillText(e.letter, x, y + 0.5);
            });
          }
        });
      },
    };
    const prim: ISeriesPrimitive<Time> = {
      attached: (p) => (update = p.requestUpdate),
      detached: () => (update = null),
      paneViews: () => [{ zOrder: () => 'top', renderer: () => renderer }],
    };
    let kinds = '';
    const off = [
      c.panes.attachPrimitive(MAIN, prim),
      c.addHitTester({
        order: 5,
        test: (p) => {
          const e = this.find(p);
          return e ? { target: 'chart.event', ids: [e.id], data: e, title: e.title, cursor: 'pointer' } : null;
        },
      }),
      c.events.on('click', (p) => {
        const e = p.area === 'pane' ? this.find(p) : null;
        if (e) this.open(e.id, p.clientX, p.clientY);
      }),
      c.events.on('bars', (ch) => {
        if (ch.reason !== 'live' || c.data.length !== count) build();
      }),
      c.events.on('symbol', load),
      c.events.on('info', build),
      c.events.on('settings', () => {
        const { marks, earnings, dividends, splits, rolls, earningsLine, economic, news } = c.settings.get().events;
        const now = [marks, earnings, dividends, splits, rolls, earningsLine, economic, news].join();
        if (now === kinds) return;
        kinds = now;
        build();
        more();
      }),
      eventSources.changed.on('changed', load),
    ];
    load();
    return () => {
      abort.abort();
      off.forEach((f) => f());
    };
  }

  private shown(): ChartEvent[] {
    const s = this.c?.settings.get().events;
    if (!s?.marks) return [];
    const on: Record<string, boolean> = { earnings: s.earnings, dividend: s.dividends, split: s.splits, roll: s.rolls, economic: s.economic, news: s.news };
    return Array.from(this.batches.values()).flatMap((b) => b.events.filter((e) => (on[e.kind] ?? true) && this.known(e)));
  }

  /** In a replay an event is there from its day on, results of a company when that day is over. */
  private known(e: ChartEvent): boolean {
    const { c } = this;
    if (!c?.replay) return true;
    if (e.at !== undefined) return e.at < c.replay.time;
    return dateStart(e.date, c.info?.timezone ?? c.zone()) + (e.kind === 'earnings' ? DAY : 0) < c.replay.time;
  }

  private find(p: PointerInfo): ChartEvent | null {
    const { c } = this;
    const height = c?.panes.rect(MAIN)?.height;
    if (!c || p.pane !== MAIN || !height || p.paneY < height - 80) return null;
    const reach = p.touch ? R + 6 : R + 1;
    for (const m of this.marks) {
      const x = c.time.logicalToX(m.at);
      if (x === null || Math.abs(x - p.paneX) > reach) continue;
      const k = m.events.findIndex((_, i) => Math.abs(height - R - 4 - i * (R * 2 + 2) - p.paneY) <= reach);
      if (k >= 0) return m.events[k];
    }
    return null;
  }

  /** Height the marks take up at the bottom of the chart around an x, for what else stands there */
  stackAt(x: number, reach: number): number {
    let most = 0;
    for (const m of this.marks) {
      const at = this.c?.time.logicalToX(m.at) ?? null;
      if (at !== null && Math.abs(at - x) < reach + R) most = Math.max(most, m.events.length);
    }
    return most * (R * 2 + 2);
  }

  get(id: string): ChartEvent | undefined {
    return this.marks.flatMap((m) => m.events).find((e) => e.id === id) ?? this.shown().find((e) => e.id === id);
  }

  /** Middle of the day it is about, to scroll there. */
  timeOf(id: string): number | null {
    const e = this.get(id);
    if (e?.at !== undefined && this.c && isIntraday(this.c.tf)) return e.at;
    return e && this.c ? startOf(e, this.c.info?.timezone ?? this.c.zone(), '1D') + (isIntraday(this.c.tf) ? DAY / 2 : 0) : null;
  }

  open(id: string, x: number, y: number): void {
    const e = this.get(id);
    if (!e) return;
    const row = (label: string, text: string, color = '', url?: string): HTMLElement =>
      h('div', { class: `readout-row${url ? ' long' : ''}` }, h('span', null, label), url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', referrerPolicy: 'no-referrer' }, text) : h('b', { style: { color } }, text));
    openPopover(
      { x, y },
      h(
        'div',
        { class: 'event-card' },
        h('div', { class: 'event-title' }, h('i', { style: { background: e.color } }, e.letter), h('span', null, e.title), e.expected ? h('em', null, t(e.at === undefined ? 'ev.expected' : 'ev.toCome')) : null),
        e.at === undefined && row(t(e.kind === 'dividend' ? 'ev.exDate' : 'ev.date'), e.date),
        e.rows.map((r) => row(r.label, r.text, r.color, r.url)),
        e.note ? h('p', { class: 'event-note' }, e.note) : null,
      ),
      { label: e.title, transient: true },
    );
  }
}

export const eventMarksOf = (c: ChartController): EventMarksPlugin | undefined => c.plugin<EventMarksPlugin>('event-marks');
