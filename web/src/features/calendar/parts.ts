import { t } from '../../core/i18n';
import { commands } from '../../core/commands';
import { h, setText } from '../../ui/dom';
import { dateField } from '../../ui/date-field';
import { icon } from '../../ui/icons';
import type { Status } from '../markets/status';
import type { CalendarState } from './api';
import { view, zoneNow } from './state';
import { formatClock, formatDate } from '../../core/time';
import { addDays, dateAt, dateText, dayText, mondayOf, shortDay, weekText } from './week';

/** The rows as they are shown, for the clipboard and for a file */
export interface Table {
  name: string;
  head: string[];
  rows: string[][];
}

/** One of the calendars */
export interface Sheet {
  /** What stands in the bar beside the names of the calendars */
  tools: HTMLElement[];
  el: HTMLElement;
  refresh(): void;
  /** Goes to a time, Unix seconds */
  show?(at: number): void;
  toggle?(id: string): void;
  /** What is chosen in it, for when one comes back */
  keep?(): unknown;
  table(): Table;
  destroy(): void;
}

export interface Frame {
  status: Status;
  /** Over the list, about what is wrong with it; '' for nothing */
  say(text: string): void;
  /** What `keep` of this calendar said when it was left a little while ago */
  kept?: unknown;
}

export const nowSec = (): number => Date.now() / 1000;
/** The time of an answer, with the date when it is not of today */
export function ageOf(asOf: number): string {
  if (!asOf) return '';
  const zone = zoneNow();
  const day = dateAt(asOf, zone);
  return `${day === dateAt(nowSec(), zone) ? '' : `${dateText(day)} `}${formatClock(asOf, { zone })}`;
}

/** What is to be said of an answer whose source is silent */
export function trouble(r: CalendarState, empty: boolean): string {
  if (r.state !== 'unavailable') return '';
  if (!empty) return t('cal.unavailable', { time: ageOf(r.asOf) });
  return r.next ? t('cal.unavailable.empty', { time: ageOf(r.next) }) : t('cal.unavailable.empty.soon');
}

/** Nothing is known: what `trouble` says is all there is to say, not that the week is empty. */
export const isSilent = (r: CalendarState, list: readonly unknown[]): boolean => r.state === 'unavailable' && list.length === 0;

/** Asks again after a while, but only while the page is looked at. */
export class Again {
  private timer = 0;
  private due = 0;
  private readonly seen = (): void => {
    if (this.due > 0 && !document.hidden && Date.now() >= this.due) this.fire();
  };

  constructor(private readonly ask: () => void) {
    document.addEventListener('visibilitychange', this.seen);
  }

  in(ms: number): void {
    window.clearTimeout(this.timer);
    this.due = Date.now() + ms;
    this.timer = window.setTimeout(() => {
      // The clock of the page may stand still in a test, so the timer has the last word.
      if (!document.hidden) this.fire();
    }, ms);
  }

  private fire(): void {
    window.clearTimeout(this.timer);
    this.due = 0;
    this.ask();
  }

  destroy(): void {
    window.clearTimeout(this.timer);
    document.removeEventListener('visibilitychange', this.seen);
  }
}

/** "1 dividend", "5 dividends": what a list has, with where it is from. */
export const counted = (key: string, n: number, vars: Record<string, string>): string => t(n === 1 ? `${key}.one` : key, { n, ...vars });

/** How long until a list is asked for again: soon while the rest is on its way */
export const pause = (r: CalendarState): number => (r.more ? 4_000 : r.state === 'unavailable' ? Math.max(15_000, Math.min(600_000, ((r.next ?? 0) - nowSec()) * 1000 + 1_000)) : 600_000);

export interface WeekNav {
  el: HTMLElement;
  monday(): string;
  /** The week that holds a date */
  go(date: string): void;
  draw(): void;
}

/** A week with buttons for the ones beside it and a field for a date */
export function weekNav(changed: (date: string) => void, begin?: string): WeekNav {
  let monday = mondayOf(begin ?? dateAt(nowSec(), zoneNow()));
  const name = h('span', { class: 'cal-week' });
  const field = dateField('', { time: false, today: dateAt(nowSec(), zoneNow()) });
  field.input.classList.add('cal-date');
  field.input.setAttribute('aria-label', t('cal.week.pick'));
  field.input.dataset.act = 'date';
  field.input.addEventListener('change', () => {
    const date = field.value();
    if (date && Number(date.slice(0, 4)) > 2000) go(date);
  });
  const go = (date: string): void => {
    monday = mondayOf(date);
    field.input.value = date;
    draw();
    changed(date);
  };
  const step = (n: number, tip: string, sign: string, act: string): HTMLElement => h('button', { type: 'button', class: 'icon-btn sm', tip: t(tip), data: { act }, on: { click: () => go(addDays(monday, n)) } }, icon(sign));
  const today = h('button', { type: 'button', class: 'mk-pill', data: { act: 'today' }, on: { click: () => go(dateAt(nowSec(), zoneNow())) } }, t('cal.week.this'));
  const draw = (): void => {
    setText(name, weekText(monday));
    today.classList.toggle('on', monday === mondayOf(dateAt(nowSec(), zoneNow())));
  };
  draw();
  field.input.value = begin ?? dateAt(nowSec(), zoneNow());
  return { el: h('div', { class: 'cal-nav' }, step(-7, 'cal.week.prev', 'chevron-left', 'prev'), today, step(7, 'cal.week.next', 'chevron-right', 'next'), name, field.el), monday: () => monday, go, draw };
}

export interface DayStrip {
  /** The day that is chosen, '' for the whole week */
  day(): string;
  clear(): void;
  /** The days of a week with how much each has */
  el(monday: string, counts: ReadonlyMap<string, number>): HTMLElement;
}

/** One day of the week, or all of it */
export function dayStrip(changed: () => void, day = ''): DayStrip {
  const chip = (date: string, text: string, tip: string, n?: number): HTMLElement =>
    h('button', { type: 'button', class: `cal-chip${date === day ? ' on' : ''}${date !== '' && date === dateAt(nowSec(), zoneNow()) ? ' today' : ''}`, tip, 'aria-pressed': String(date === day), disabled: n === 0 && date !== day, data: { id: `day ${date}` }, on: { click: () => { day = date === day ? '' : date; changed(); } } }, text, n !== undefined && h('i', null, String(n)));
  return {
    day: () => day,
    clear: () => {
      day = '';
    },
    el: (monday, counts) =>
      h('div', { class: 'cal-days', role: 'group', 'aria-label': t('cal.days') }, chip('', t('cal.days.all'), t('cal.days.all')), [0, 1, 2, 3, 4, 5, 6].map((n) => addDays(monday, n)).map((date) => chip(date, shortDay(date), dayText(date), counts.get(date) ?? 0))),
  };
}

/** How many of a list fall on each day */
export function countBy<T>(list: readonly T[], day: (x: T) => string): Map<string, number> {
  const by = new Map<string, number>();
  for (const x of list) by.set(day(x), (by.get(day(x)) ?? 0) + 1);
  return by;
}

export interface Pill {
  el: HTMLButtonElement;
  set(value: string): void;
}

/** A button that names a filter and what it is set to */
export function pill(name: string, label: string, open: (el: HTMLElement) => void): Pill {
  const text = h('span', { class: 'mk-pill-text' });
  const el: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: name }, on: { click: () => open(el) } }, text, icon('chevron-down'));
  return {
    el,
    set: (value) => {
      setText(text, value ? `${t(label)}: ${value}` : t(label));
      el.classList.toggle('on', value !== '');
    },
  };
}

export const resetPill = (): HTMLButtonElement => h('button', { type: 'button', class: 'mk-pill', data: { act: 'reset' }, on: { click: () => commands.run('calendar.reset') } }, icon('x'), t('cal.reset'));

export const none = (text: string, reset = false): HTMLElement => h('div', { class: 'cal-none' }, h('p', null, text), reset && resetPill());

/** Heading of a day; today says so. */
export function dayHead(date: string, text: string, n: number): HTMLElement {
  const today = date === dateAt(nowSec(), zoneNow());
  return h('h2', { class: `cal-day${today ? ' today' : ''}`, data: { day: date } }, text, today && h('em', null, t('cal.today')), h('span', { class: 'cal-day-n' }, String(n)));
}

/** Values of a property in the order they come, with what belongs to each */
export function groupBy<T>(list: readonly T[], key: (x: T) => string): Array<[string, T[]]> {
  const by = new Map<string, T[]>();
  for (const x of list) {
    const k = key(x);
    const own = by.get(k);
    if (own) own.push(x);
    else by.set(k, [x]);
  }
  return Array.from(by);
}

/** Draws a list anew and gives the focus back to the row that had it. What looks the same stays: a finger or a pointer may be on it. */
export function redraw(place: HTMLElement, children: Array<Node | false>): void {
  const had = document.activeElement instanceof HTMLElement && place.contains(document.activeElement) ? document.activeElement.closest<HTMLElement>('[data-id]')?.dataset.id : undefined;
  const old = new Map(Array.from(place.children, (c) => [c.outerHTML, c] as const));
  const next = children
    .filter((x): x is Node => x !== false)
    .map((x) => {
      const same = x instanceof HTMLElement ? old.get(x.outerHTML) : undefined;
      if (same) old.delete(same.outerHTML);
      return same ?? x;
    });
  if (next.length === place.childNodes.length && next.every((x, i) => x === place.childNodes[i])) return;
  place.replaceChildren(...next);
  if (had) place.querySelector<HTMLElement>(`[data-id="${CSS.escape(had)}"]`)?.focus({ preventScroll: true });
}

export const isoToday = (): string => formatDate(nowSec(), { zone: zoneNow() });
export const filters = view;
