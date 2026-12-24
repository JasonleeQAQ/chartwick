import type { IPrimitivePaneRenderer, ISeriesPrimitive, Time } from 'lightweight-charts';
import { formatDate, intervalSeconds, isIntraday, zoneOffset, type Zone } from '../../core/time';
import { h } from '../../ui/dom';
import { openPopover } from '../../ui/popover';
import type { ChartController } from '../controller';
import { MAIN } from '../panes';
import type { ChartPlugin } from '../plugins';
import type { PointerInfo } from '../pointer';
import { dashOf, FONT } from '../theme';
import './events.css';
import { t } from '../../core/i18n';
import { bunchTarget, drawCount, openBunch, type BunchItem } from './bunch';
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

/** Marks of neighbouring bars that share a place at the bottom, or those of a single bar */
export interface Bunch {
  at: number;
  parts: Mark[];
  /** Too many or too close to be drawn one by one */
  many: boolean;
}

/** Higher than this the marks of one bar would stand among the prices. */
const HIGHEST = 4;

/**
 * Puts together what would cover each other at this width of a bar. It begins with the newest, whose place the
 * bunch has, and looks at all marks and not only at those on the screen: so nothing changes while the chart is moved.
 */
export function bunchMarks(marks: readonly Mark[], spacing: number): Bunch[] {
  const out: Bunch[] = [];
  for (let i = marks.length - 1; i >= 0; i--) {
    const m = marks[i];
    const last = out.at(-1);
    if (last && (last.at - m.at) * spacing < R * 2) {
      last.parts.unshift(m);
      last.many = true;
    } else out.push({ at: m.at, parts: [m], many: m.events.length > HIGHEST });
  }
  return out.reverse();
}

const eventsOf = (b: Bunch): ChartEvent[] => b.parts.flatMap((m) => m.events);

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
          const s = c.settings.get().events;
          const lines = [
            { kind: 'earnings', on: s.earningsLine, color: s.earningsLineColor, dash: dashOf(s.earningsLineStyle) },
            { kind: 'economic', on: s.economicLine, color: s.economicLineColor, dash: dashOf(s.economicLineStyle) },
          ].filter((l) => l.on);
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = `600 10px ${FONT}`;
          const yOf = (k: number): number => mediaSize.height - R - 4 - k * (R * 2 + 2);
          const bunches = this.bunches();
          for (const b of lines.length > 0 ? bunches : []) {
            for (const m of b.parts) for (const l of lines) {
              const k = m.events.findIndex((e) => e.kind === l.kind);
              const x = k < 0 ? null : c.time.logicalToX(m.at);
              if (x === null || x < -R || x > mediaSize.width + R) continue;
              // A colour of his own has an opacity of its own.
              ctx.globalAlpha = l.color ? 1 : 0.5;
              ctx.strokeStyle = l.color || m.events[k].color;
              ctx.setLineDash(l.dash);
              ctx.beginPath();
              ctx.moveTo(x, 0);
              ctx.lineTo(x, yOf(b.many ? 0 : k) - R);
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.globalAlpha = 1;
            }
          }
          for (const b of bunches) {
            const x = c.time.logicalToX(b.at);
            if (x === null || x < -R || x > mediaSize.width + R) continue;
            const events = eventsOf(b);
            if (b.many) {
              const one = events.every((e) => e.kind === events[0].kind);
              drawCount(ctx, { x, y: yOf(0) }, events.length, { color: one ? events[0].color : c.palette().muted, bg: c.palette().bg, expected: events.every((e) => e.expected) }, R);
              continue;
            }
            events.forEach((e, k) => {
              const y = yOf(k);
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
          const b = this.find(p);
          if (b?.many) return bunchTarget(() => this.itemsOf(b), eventsOf(b).length);
          const e = b && this.at(b, p);
          return e ? { target: 'chart.event', ids: [e.id], data: e, title: e.title, cursor: 'pointer' } : null;
        },
      }),
      c.events.on('click', (p) => {
        const b = p.area === 'pane' ? this.find(p) : null;
        if (b?.many) openBunch(this.itemsOf(b), p.clientX, p.clientY);
        const e = b && !b.many && this.at(b, p);
        if (e) this.open(e.id, p.clientX, p.clientY);
      }),
      c.events.on('bars', (ch) => {
        if (ch.reason !== 'live' || c.data.length !== count) build();
      }),
      c.events.on('symbol', load),
      c.events.on('info', build),
      c.events.on('settings', () => {
        const { marks, earnings, dividends, splits, rolls, economic, economicNext, news } = c.settings.get().events;
        const now = [marks, earnings, dividends, splits, rolls, economic, economicNext, news].join();
        // Lines and their looks are asked for when they are drawn.
        if (now === kinds) return update?.();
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
    return Array.from(this.batches.values()).flatMap((b) => b.events.filter((e) => (on[e.kind] ?? true) && (e.kind !== 'economic' || !s.economicNext || e.expected) && this.known(e)));
  }

  /** In a replay an event is there from its day on, results of a company when that day is over. */
  private known(e: ChartEvent): boolean {
    const { c } = this;
    if (!c?.replay) return true;
    if (e.at !== undefined) return e.at < c.replay.time;
    return dateStart(e.date, c.info?.timezone ?? c.zone()) + (e.kind === 'earnings' ? DAY : 0) < c.replay.time;
  }

  private kept: { marks: readonly Mark[]; spacing: number; list: Bunch[] } | null = null;
  /** What is drawn at the present width of a bar */
  bunches(): readonly Bunch[] {
    const spacing = this.c?.lwc.timeScale().options().barSpacing ?? 1;
    if (this.kept?.marks !== this.marks || this.kept.spacing !== spacing) this.kept = { marks: this.marks, spacing, list: bunchMarks(this.marks, spacing) };
    return this.kept.list;
  }

  /** The events of a bunch for its list and its menu, newest first */
  private itemsOf(b: Bunch): BunchItem[] {
    const c = this.c as ChartController;
    return eventsOf(b)
      .reverse()
      .map((e) => ({
        sign: e.letter,
        color: e.color,
        expected: e.expected,
        label: e.title,
        hint: e.at === undefined ? e.date : c.formatTime(e.at),
        menu: { target: 'chart.event', chart: c, pane: MAIN, ids: [e.id], data: e, title: e.title },
        open: (x, y) => this.open(e.id, x, y),
      }));
  }

  private find(p: PointerInfo): Bunch | null {
    const { c } = this;
    const height = c?.panes.rect(MAIN)?.height;
    if (!c || p.pane !== MAIN || !height || p.paneY < height - 80) return null;
    const reach = p.touch ? R + 6 : R + 1;
    // A finger may reach two of them: the nearer one is meant.
    let best: { b: Bunch; far: number } | null = null;
    for (const b of this.bunches()) {
      const x = c.time.logicalToX(b.at);
      const far = x === null ? Infinity : Math.abs(x - p.paneX);
      if (far <= reach && far < (best?.far ?? Infinity) && (b.many ? Math.abs(height - R - 4 - p.paneY) <= reach : this.at(b, p))) best = { b, far };
    }
    return best?.b ?? null;
  }

  /** The one of a stack that lies at a height */
  private at(b: Bunch, p: PointerInfo): ChartEvent | null {
    const height = this.c?.panes.rect(MAIN)?.height ?? 0;
    const reach = p.touch ? R + 6 : R + 1;
    return eventsOf(b).find((_, i) => Math.abs(height - R - 4 - i * (R * 2 + 2) - p.paneY) <= reach) ?? null;
  }

  /** Height the marks take up at the bottom of the chart around an x, for what else stands there */
  stackAt(x: number, reach: number): number {
    let most = 0;
    for (const b of this.bunches()) {
      const at = this.c?.time.logicalToX(b.at) ?? null;
      if (at !== null && Math.abs(at - x) < reach + R) most = Math.max(most, b.many ? 1 : eventsOf(b).length);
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
