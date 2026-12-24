import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { formatClock } from '../../core/time';
import { isAbort } from '../../net/api';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { getEconomic, type EconomicEvent, type EconomicReply } from '../calendar/api';
import '../calendar/calendar.css';
import { levelBars, passes } from '../calendar/economic';
import { aboutText, countryName, figureName, valueText } from '../calendar/figures';
import { registerCalendarMenus } from '../calendar/menus';
import '../calendar/page-messages';
import { Again, nowSec, pause, redraw, trouble, type Table } from '../calendar/parts';
import { isFiltered, onChartZone, view, zoneNow, type CalendarView } from '../calendar/state';
import { dateAt, dayText } from '../calendar/week';

const HOUR = 3600;
const BEFORE = 12 * HOUR;
const AFTER = 72 * HOUR;
const PAST = 2;
const NEXT = 8;

/** The last figures that came out and the next ones, as the calendar lets them through */
export function around(events: readonly EconomicEvent[], v: CalendarView, now: number): EconomicEvent[] {
  const list = events.filter((e) => passes(e, v)).sort((a, b) => a.at - b.at);
  const next = list.findIndex((e) => e.at > now);
  const at = next < 0 ? list.length : next;
  return list.slice(Math.max(0, at - PAST), at + NEXT);
}

export interface Card {
  el: HTMLElement;
  refresh(): void;
  destroy(): void;
}

/** What is announced about the economy in these days */
export function createToday(): Card {
  const el = h('div', { class: 'wd-today' });
  let last: EconomicReply | null = null;
  let failed = '';
  let asking: AbortController | null = null;
  let shown: EconomicEvent[] = [];

  const open = (at?: number): void => void commands.run('calendar.open', { part: 'economic', at });
  const figure = (e: EconomicEvent): string => (e.actual ? valueText(e.actual, e.unit) : e.forecast ? `${t('cal.col.forecast')} ${valueText(e.forecast, e.unit)}` : e.previous ? `${t('cal.col.previous')} ${valueText(e.previous, e.unit)}` : '');
  const row = (e: EconomicEvent): HTMLElement => {
    const r = h(
      'button',
      { type: 'button', class: `wd-event${e.at <= nowSec() ? ' past' : ''}`, data: { id: e.id }, on: { click: () => open(e.at) } },
      h('span', { class: 'wd-time' }, formatClock(e.at, { zone: zoneNow() })),
      h('b', { class: 'cal-code' }, e.country || '–'),
      levelBars(e.level),
      h('span', { class: 'wd-what' }, figureName(e), h('small', null, aboutText(e))),
      h('span', { class: `wd-figure${e.actual ? ' out' : ''}` }, figure(e)),
    );
    menuTarget(r, () => ({ target: 'calendar.event', ids: [e.id], data: e, title: `${countryName(e.country)} · ${figureName(e)}` }));
    return r;
  };
  const say = (text: string): HTMLElement => h('p', { class: 'wd-note' }, text);

  const draw = (): void => {
    if (!last) {
      shown = [];
      return redraw(el, [say(failed || t('world.wait'))]);
    }
    const zone = zoneNow();
    const v = view.get();
    shown = around(last.events, v, nowSec());
    const wrong = failed || trouble(last, last.events.length === 0);
    const out: HTMLElement[] = wrong ? [say(wrong)] : [];
    if (shown.length === 0 && !wrong) out.push(say(t(last.more ? 'world.wait' : isFiltered(v) && last.events.length > 0 ? 'world.calendar.filtered' : 'world.calendar.none')));
    let day = '';
    for (const e of shown) {
      const on = dateAt(e.at, zone);
      if (on !== day) out.push(h('h3', { class: 'wd-day', data: { day: on } }, dayText(on)));
      day = on;
      out.push(row(e));
    }
    redraw(el, out);
  };
  const load = (): void => {
    asking?.abort();
    const own = (asking = new AbortController());
    getEconomic(nowSec() - BEFORE, nowSec() + AFTER, own.signal).then(
      (r) => {
        if (own.signal.aborted) return;
        failed = '';
        last = r;
        draw();
        again.in(pause(r));
      },
      (err: Error) => {
        if (own.signal.aborted || isAbort(err)) return;
        failed = t('world.failed', { error: err.message });
        draw();
        again.in(60_000);
      },
    );
  };
  const again = new Again(load);
  const clock = window.setInterval(() => !document.hidden && draw(), 60_000);

  const table = (): Table => ({
    name: 'economic',
    head: [t('cal.col.time'), t('cal.col.country'), t('cal.col.name'), t('cal.col.actual'), t('cal.col.forecast'), t('cal.col.previous')],
    rows: shown.map((e) => [new Date(e.at * 1000).toISOString(), e.country, figureName(e), ...[e.actual, e.forecast, e.revised ?? e.previous].map((x) => valueText(x, e.unit))]),
  });
  const off = [
    // "Details" leads to the calendar itself, where the row has them.
    registerCalendarMenus(() => ({ tools: [], el, refresh: load, toggle: (id) => open(shown.find((e) => e.id === id)?.at), table, destroy: () => undefined })),
    view.on(draw),
    onChartZone(draw),
  ];
  menuTarget(el, () => ({ target: 'calendar.list', title: t('world.calendar') }));
  draw();
  load();
  return {
    el,
    refresh: load,
    destroy: () => {
      off.forEach((f) => f());
      window.clearInterval(clock);
      again.destroy();
      asking?.abort();
    },
  };
}
