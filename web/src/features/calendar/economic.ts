import { getLang, t } from '../../core/i18n';
import { formatClock } from '../../core/time';
import { isAbort } from '../../net/api';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { commandItem, compactItems, openMenu, type MenuItem } from '../../ui/menu';
import { zoneName } from '../../chart/zones';
import { getEconomic, TOPICS, type EconomicEvent, type EconomicReply } from './api';
import { createDetail } from './detail';
import { aboutText, againstForecast, countryName, figureName, valueText } from './figures';
import { ageOf, Again, countBy, counted, dayHead, dayStrip, groupBy, isSilent, none, nowSec, pause, pill, redraw, resetPill, trouble, weekNav, type Frame, type Sheet, type Table } from './parts';
import { isFiltered, LARGEST, MAJOR, OTHERS, onChartZone, view, ZONES, zoneNow, type CalendarView } from './state';
import { addDays, dateAt, dayText, startOf } from './week';

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

export const passes = (e: EconomicEvent, v: CalendarView): boolean => e.level >= v.level && (v.countries.length === 0 || v.countries.includes(e.country)) && (v.topics.length === 0 || v.topics.includes(e.topic));

/** A choice in a menu that stays open */
const choice = (label: string, on: () => boolean, run: () => void, hint?: string): MenuItem => ({ label, hint, checked: on(), keepOpen: true, now: on, run });
const toggled = <T>(list: readonly T[], x: T): T[] => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);

function openCountries(anchor: HTMLElement, present: readonly string[]): void {
  const set = (countries: readonly string[]) => (): void => view.set({ countries: [...countries] });
  const codes = Array.from(new Set([...LARGEST, ...OTHERS, ...present])).filter((c) => /^[A-Z]{2}$/.test(c));
  const whole = (label: string, list: readonly string[]): MenuItem => choice(label, () => sameSet(view.get().countries, list), set(list));
  openMenu(
    anchor,
    [
      whole('cal.countries.all', []),
      whole('cal.countries.major', MAJOR),
      whole('cal.countries.largest', LARGEST),
      'separator',
      ...codes.map((c) => choice(countryName(c), () => view.get().countries.includes(c), () => view.set({ countries: toggled(view.get().countries, c) }), c)),
    ],
    { sheet: true, title: t('cal.countries') },
  );
}

const openTopics = (anchor: HTMLElement): void =>
  void openMenu(
    anchor,
    [choice('cal.topics.all', () => view.get().topics.length === 0, () => view.set({ topics: [] })), 'separator', ...TOPICS.map((x) => choice(`cal.topic.${x}`, () => view.get().topics.includes(x), () => view.set({ topics: toggled(view.get().topics, x) })))],
    { sheet: true, title: t('cal.topics') },
  );
const openLevels = (anchor: HTMLElement): void => void openMenu(anchor, compactItems([1, 2, 3].map((level) => commandItem('calendar.level', { arg: { level }, label: `cal.level.${level}`, icon: undefined }))), { sheet: true, title: t('cal.level') });
const zoneLabel = (zone: string): string => (zone === 'chart' ? t('cal.zone.chart') : zoneName(zone));
const openZones = (anchor: HTMLElement): void => void openMenu(anchor, ZONES.map((zone) => ({ label: zoneLabel(zone), checked: view.get().zone === zone, run: () => view.set({ zone }) })), { sheet: true, title: t('cal.zone') });

export const levelBars = (n: number): HTMLElement => h('span', { class: `cal-level l${n}`, role: 'img', 'aria-label': t(`cal.level.is.${n}`), tip: t(`cal.level.is.${n}`) }, h('i'), h('i'), h('i'));

/** Figures about the economy, a week at a time. */
export function createEconomic(f: Frame): Sheet {
  let last: EconomicReply | null = null;
  let asking: AbortController | null = null;
  let failed = '';
  let open: { id: string; el: HTMLElement; destroy(): void } | null = null;
  /** A day or a moment the list is to begin with, once it is there */
  let aim: { at?: number; day?: string } | null = null;
  let zone = zoneNow();

  const kept = (f.kept ?? {}) as { monday?: string; day?: string };
  const el = h('div', { class: 'cal-list', role: 'table' });
  const days = dayStrip(() => {
    if (open && !shown().some((e) => e.id === open?.id)) close();
    draw();
    if (el.parentElement) el.parentElement.scrollTop = 0;
  }, kept.day);
  const nav = weekNav((date) => {
    days.clear();
    aim = { day: date };
    last = null;
    close();
    draw();
    load();
  }, kept.monday);
  const levels = pill('level', 'cal.level', openLevels);
  const countries = pill('countries', 'cal.countries', (a) => openCountries(a, last?.events.map((e) => e.country) ?? []));
  const topics = pill('topics', 'cal.topics', openTopics);
  const zones = pill('zone', 'cal.zone', openZones);
  const reset = resetPill();

  const close = (): void => {
    open?.destroy();
    open = null;
  };
  const toggle = (id: string): void => {
    const e = last?.events.find((x) => x.id === id);
    const was = open?.id;
    close();
    if (e && was !== id) open = { id, ...createDetail(e) };
    draw();
    if (open) el.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  const cell = (cls: string, ...inner: Parameters<typeof h>[2][]): HTMLElement => h('span', { class: `cal-cell ${cls}`, role: 'cell' }, ...inner);
  const figure = (of: 'actual' | 'forecast' | 'previous', ...inner: Parameters<typeof h>[2][]): HTMLElement => h('span', { class: `cal-cell num ${of}`, role: 'cell', data: { label: t(`cal.col.${of}`) } }, ...inner);
  const row = (e: EconomicEvent): HTMLElement => {
    const side = againstForecast(e);
    const isOpen = open?.id === e.id;
    const r = h(
      'div',
      {
        class: `cal-row lv${e.level}${e.at <= nowSec() ? ' past' : ''}${isOpen ? ' open' : ''}`,
        role: 'row',
        tabIndex: 0,
        'aria-expanded': String(isOpen),
        data: { id: e.id, country: e.country, level: String(e.level) },
        on: {
          click: () => toggle(e.id),
          keydown: (ev) => {
            if (ev.key !== 'Enter' && ev.key !== ' ') return;
            ev.preventDefault();
            toggle(e.id);
          },
        },
      },
      cell('time', formatClock(e.at, { zone })),
      cell('land', h('b', { class: 'cal-code' }, e.country || '–'), h('span', null, countryName(e.country))),
      cell('level', levelBars(e.level)),
      cell('name', h('span', { class: 'cal-name' }, figureName(e)), h('span', { class: 'cal-about-row' }, aboutText(e))),
      figure('actual', side ? h('i', { class: 'cal-side', tip: t(side > 0 ? 'cal.above' : 'cal.below') }, side > 0 ? '▲' : '▼') : null, valueText(e.actual, e.unit) || (e.at <= nowSec() ? '…' : '—')),
      figure('forecast', valueText(e.forecast, e.unit) || '—'),
      figure('previous', h('span', { class: e.revised ? 'cal-revised' : '', tip: e.revised ? t('cal.revised', { value: valueText(e.previous, e.unit) }) : undefined }, valueText(e.revised ?? e.previous, e.unit) || '—')),
    );
    menuTarget(r, () => ({ target: 'calendar.event', ids: [e.id], data: e, title: `${countryName(e.country)} · ${figureName(e)}` }));
    return r;
  };

  const ofWeek = (): EconomicEvent[] => {
    const v = view.get();
    return (last?.events ?? []).filter((e) => passes(e, v));
  };
  const shown = (): EconomicEvent[] => ofWeek().filter((e) => days.day() === '' || dateAt(e.at, zone) === days.day());

  function draw(): void {
    const v = view.get();
    zone = zoneNow(v);
    nav.draw();
    levels.set(v.level === 1 ? '' : t(`cal.level.${v.level}`));
    countries.set(v.countries.length === 0 ? '' : sameSet(v.countries, MAJOR) ? t('cal.countries.major') : sameSet(v.countries, LARGEST) ? t('cal.countries.largest') : v.countries.length <= 3 ? v.countries.map(countryName).join(', ') : t('cal.countries.n', { n: v.countries.length }));
    topics.set(v.topics.length === 0 ? '' : v.topics.length <= 2 ? v.topics.map((x) => t(`cal.topic.${x}`)).join(', ') : String(v.topics.length));
    zones.set(zoneName(zone));
    zones.el.classList.toggle('on', v.zone !== 'chart');
    reset.hidden = !isFiltered(v);
    if (!last) return redraw(el, [failed === '' && none(t('cal.loading'))]);
    const list = shown();
    f.say([last.source === 'ForexFactory' && t('cal.backup'), failed || trouble(last, last.events.length === 0)].filter(Boolean).join(' '));
    if (isSilent(last, last.events)) return f.status.plain(''), redraw(el, []);
    f.status.plain(counted('cal.from', list.length, { source: last.source === 'ForexFactory' ? 'ForexFactory' : getLang() === 'zh' ? '华尔街见闻' : 'Wallstreetcn', time: ageOf(last.asOf) }) + (last.more ? ` · ${t('cal.reading')}` : ''));
    const strip = days.el(nav.monday(), countBy(ofWeek(), (e) => dateAt(e.at, zone)));
    if (list.length === 0) return redraw(el, [days.day() !== '' && strip, none(t(last.events.length > 0 ? 'cal.none' : last.more ? 'cal.loading' : 'cal.none.week'), last.events.length > 0 && isFiltered(v))]);
    const now = nowSec();
    const today = dateAt(now, zone);
    const out: HTMLElement[] = [];
    for (const [day, events] of groupBy(list, (e) => dateAt(e.at, zone))) {
      out.push(dayHead(day, dayText(day), events.length));
      const next = day === today ? events.findIndex((e) => e.at > now) : -1;
      events.forEach((e, i) => {
        if (i === next) out.push(h('div', { class: 'cal-now' }, h('span', null, t('cal.now', { time: formatClock(now, { zone }) }))));
        out.push(row(e));
        if (open?.id === e.id) out.push(open.el);
      });
    }
    redraw(el, [
      strip,
      h('div', { class: 'cal-row cal-head', role: 'row' }, (['time', 'country', 'level', 'name', 'actual', 'forecast', 'previous'] as const).map((c) => h('span', { class: `cal-cell ${{ time: 'time', country: 'land', level: 'level', name: 'name', actual: 'num actual', forecast: 'num forecast', previous: 'num previous' }[c]}`, role: 'columnheader' }, t(`cal.col.${c}`)))),
      ...out,
    ]);
    if (aim) seek(list);
  }

  /** Brings what was asked for to the top: a release, or the first day from a date on. */
  function seek(list: readonly EconomicEvent[]): void {
    const { at, day } = aim ?? {};
    aim = null;
    const place = el.parentElement;
    if (!place) return;
    let to: Element | null | undefined;
    if (at !== undefined) {
      const e = list.find((x) => x.at >= at) ?? list.at(-1);
      to = e && el.querySelector(`[data-id="${CSS.escape(e.id)}"]`);
      if (to && e?.at === at) to.classList.add('found');
    } else to = Array.from(el.querySelectorAll<HTMLElement>('.cal-day')).find((x) => (x.dataset.day ?? '') >= (day ?? ''));
    if (!to) return;
    const head = el.querySelector<HTMLElement>('.cal-head')?.offsetHeight ?? 0;
    place.scrollTop += to.getBoundingClientRect().top - place.getBoundingClientRect().top - head - (at === undefined ? 0 : 60);
  }

  /** A figure that is due is asked for every minute until it is there. */
  const waits = (r: EconomicReply): boolean => r.events.some((e) => e.actual === undefined && e.at <= nowSec() + 60 && e.at > nowSec() - 3600);
  const load = (): void => {
    asking?.abort();
    const own = (asking = new AbortController());
    zone = zoneNow();
    getEconomic(startOf(nav.monday(), zone), startOf(addDays(nav.monday(), 7), zone) - 1, own.signal).then(
      (r) => {
        if (own.signal.aborted) return;
        failed = '';
        last = r;
        draw();
        again.in(r.more || !waits(r) ? pause(r) : 60_000);
      },
      (err: Error) => {
        if (own.signal.aborted || isAbort(err)) return;
        failed = t('cal.failed', { error: err.message });
        f.say(failed);
        draw();
        again.in(60_000);
      },
    );
  };
  const again = new Again(load);
  // What was to come is past now, and the line moves on.
  const clock = window.setInterval(() => !document.hidden && last && !open && draw(), 60_000);

  const show = (at: number): void => {
    nav.go(dateAt(at, zoneNow()));
    aim = { at };
  };
  const off = [
    view.on(() => {
      const moved = zoneNow() !== zone;
      draw();
      // Another zone begins and ends the week at other hours.
      if (moved) load();
    }),
    onChartZone(() => {
      if (zoneNow() === zone) return;
      draw();
      load();
    }),
  ];
  // Where one was before is the calendar's to find.
  if (!kept.monday) aim = { day: dateAt(nowSec(), zone) };
  draw();
  load();

  return {
    el,
    tools: [nav.el, levels.el, countries.el, topics.el, zones.el, reset],
    refresh: load,
    show,
    toggle,
    keep: () => ({ monday: nav.monday(), day: days.day() }),
    table: (): Table => ({
      name: `economic-calendar-${days.day() || nav.monday()}`,
      head: ['date', 'time', 'country', 'level', 'name', 'period', 'actual', 'forecast', 'previous'].map((c) => t(c === 'period' ? 'cal.about.period' : `cal.col.${c}`)),
      rows: shown().map((e) => [dateAt(e.at, zone), formatClock(e.at, { zone }), countryName(e.country), String(e.level), figureName(e), aboutText(e), valueText(e.actual, e.unit), valueText(e.forecast, e.unit), valueText(e.revised ?? e.previous, e.unit)]),
    }),
    destroy: () => {
      off.forEach((x) => x());
      window.clearInterval(clock);
      again.destroy();
      asking?.abort();
      close();
    },
  };
}
