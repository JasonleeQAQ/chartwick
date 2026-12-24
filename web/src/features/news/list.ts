import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { store } from '../../core/store';
import { t } from '../../core/i18n';
import { formatClock } from '../../core/time';
import { workspace } from '../../layout/workspace';
import { Kept } from '../markets/place';
import { alerts } from '../../panels/alerts/service';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { Again } from '../calendar/parts';
import { onChartZone, view as calendarView, zoneNow } from '../calendar/state';
import { getStories, type StoriesReply } from './api';
import { askedOf, shownNews } from './commands';
import { CHART, isFiltered, isSet, PARTS, type Flow, type Part } from './flow';
import { flows } from './flows';
import './news.css';
import { hasNotice } from './notice';
import { openFlows, openPart, partText } from './pickers';
import { dayHead, dayOf, linesOf, storyRow } from './rows';
import { news, type Surface } from './state';

const PAGE = 60;
const MOST = 400;
const SOON = 3_000;
const LATER = 60_000;
/** For how long a story that came while one looks is marked */
const FRESH = 120_000;
/** The arrow keys go through a watchlist faster than anybody reads. */
const REST = 400;

/** How many stories were asked for of a flow, for when one comes back to it */
const lengths = new Kept<number>();

/** Which filters mean something for a flow */
const shownParts = (f: Flow): Part[] => PARTS.filter((p) => !(p === 'markets' && f.symbol) && !((p === 'langs' || p === 'papers') && f.what === 'filings'));

export interface NewsList {
  el: HTMLElement;
  refresh(): void;
  destroy(): void;
}

/** Stories that renew themselves, with their filters. The page and the panel have one each. */
export function createNewsList(on: Surface, say: (text: string) => void = () => undefined): NewsList {
  const off = new Disposer();
  let got: StoriesReply | null = null;
  /** What came while the reader was further down */
  let held: StoriesReply | null = null;
  let failed = '';
  let limit = lengths.get(JSON.stringify([on, askedOf(on)])) ?? PAGE;
  let asked = '';
  let turn: AbortController | null = null;
  let rest = 0;
  const open = new Set<string>();
  /** When each story came, 0 for those that were there from the beginning. By a clock that a test cannot stop. */
  let came = new Map<string, number>();
  let complete = false;

  const strip = h('div', { class: 'nw-flows', role: 'tablist', 'aria-label': t('news.flows') });
  const bar = h('div', { class: 'nw-bar', role: 'toolbar', 'aria-label': t('news.filters') });
  const notice = h('div', { class: 'nw-notice', role: 'status', hidden: true });
  const arrived = h('button', { type: 'button', class: 'nw-new', hidden: true, data: { act: 'new' }, on: { click: () => take(true) } });
  const list = h('div', { class: 'nw-list' });
  const foot = h('div', { class: 'nw-foot' });
  const scroll = h('div', { class: 'nw-scroll', tabIndex: -1 }, list, foot);
  const el = h('div', { class: `nw nw-${on}` }, strip, bar, notice, h('div', { class: 'nw-body' }, arrived, scroll));
  menuTarget(scroll, () => ({ target: 'news.list', title: t('news.title'), data: { on } }));

  // --- The filters --------------------------------------------------------------

  const pillOf = (part: Part, f: Flow): HTMLElement => {
    const value = partText(f, part);
    const set = isSet(f, part);
    // What is always something needs no name in front of it.
    const text = part === 'about' || part === 'what' || part === 'langs' ? value : value ? `${t(`news.${part}`)}: ${value}` : t(`news.${part}`);
    const b: HTMLButtonElement = h('button', { type: 'button', class: `nw-pill${set ? ' on' : ''}`, 'aria-haspopup': 'true', 'aria-label': `${t(`news.${part}`)}: ${value || t('news.any')}`, data: { pill: part }, on: { click: () => openPart(b, part, on, (held ?? got)?.papers ?? []) } }, h('span', { class: 'nw-pill-text' }, text), icon('chevron-down'));
    menuTarget(b, () => ({ target: 'news.filter', title: t(`news.${part}`), data: { part, on } }));
    return b;
  };

  /** Leaves what is the same: a long press is lost when what the finger is on goes away, and any alert that fires comes here. */
  const fill = (into: HTMLElement, els: HTMLElement[]): void => {
    if (els.map((x) => x.outerHTML).join('') !== into.innerHTML) into.replaceChildren(...els);
  };

  const drawBar = (): void => {
    const { flow, open: id } = news.get(on);
    const { doc, changed } = news.opened(on);
    const focus = document.activeElement instanceof HTMLElement && el.contains(document.activeElement) ? document.activeElement.dataset.pill : undefined;
    const chip = (of: string, name: string): HTMLElement => {
      const active = id === of && (of !== '' || !isFiltered(flow));
      const b = h('button', { type: 'button', class: `nw-flow${active ? ' on' : ''}`, role: 'tab', 'aria-selected': String(active), data: { flow: of }, on: { click: () => commands.run('news.flow.open', { on, id: of }) } }, of !== '' && hasNotice({ flow: of }) && icon('bell'), name, active && changed && h('i', { title: t('news.flow.changed') }, ' •'));
      menuTarget(b, () => ({ target: 'news.flow', title: name, data: { id: of, on } }));
      return b;
    };
    const saved: HTMLButtonElement = h('button', { type: 'button', class: `nw-pill${doc ? ' on' : ''}`, 'aria-haspopup': 'true', tip: t('news.flows'), data: { pill: 'flows', open: id }, on: { click: () => openFlows(saved, on) } }, icon('folder'), (on === 'panel' || flows.list().length === 0) && h('span', { class: 'nw-pill-text' }, doc ? `${doc.data.name}${changed ? ' •' : ''}` : t('news.flows')), icon('chevron-down'));
    menuTarget(saved, () => ({ target: 'news.flow', title: doc?.data.name ?? t('news.flows'), data: { id, on } }));
    const own = flows.list();
    const chips = on === 'page' && own.length > 0;
    strip.hidden = !chips;
    if (chips) fill(strip, [chip('', t('news.all')), ...own.map((d) => chip(d.id, d.data.name)), saved]);
    const act = (command: string, arg: object, sign: string, label = commands.get(command)?.title ?? ''): HTMLElement => h('button', { type: 'button', class: 'nw-pill', data: { act: command }, on: { click: () => commands.run(command, arg) } }, icon(sign), t(label));
    fill(
      bar,
      [
        !chips && saved,
        ...shownParts(flow).map((p) => pillOf(p, flow)),
        changed && act('news.flow.save', { on }, 'save', 'common.save'),
        isFiltered(flow) && act('news.clear', { on }, 'x', 'news.clear.short'),
      ].filter((x): x is HTMLElement => x !== false),
    );
    if (focus) el.querySelector<HTMLElement>(`[data-pill="${focus}"]`)?.focus({ preventScroll: true });
  };

  // --- The stories --------------------------------------------------------------

  const words = (r: StoriesReply): string =>
    [
      r.asOf > 0 && t('news.asOf', { time: formatClock(r.asOf, { zone: zoneNow() }).slice(0, 5) }),
      t(r.total === 1 ? 'news.count.one' : 'news.count', { n: r.total }),
      (r.symbols ?? 0) > (r.asked ?? 0) && t('news.only', { n: r.asked ?? 0, all: r.symbols ?? 0 }),
    ]
      .filter(Boolean)
      .join(' · ');

  const draw = (): void => {
    const r = got;
    const { flow } = news.get(on);
    say(r ? words(r) : '');
    const silent = r?.silent ?? [];
    const said = failed ? [t('news.failed', { error: failed })] : [silent.length > 0 && t('news.silent', { names: silent.join(', ') }), r?.left && t('news.left')].filter((x) => typeof x === 'string');
    notice.hidden = said.length === 0;
    setText(notice, said.join(' '));
    const top = scroll.scrollTop;
    const focused = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement.closest<HTMLElement>('[data-id]')?.dataset.id : undefined;
    const out: HTMLElement[] = [];
    let day = '';
    for (const s of r?.stories ?? []) {
      const d = dayOf(s);
      if (d !== day) out.push(dayHead((day = d)));
      out.push(storyRow(s, on, { fresh: isFresh(s.id), open: open.has(s.id), toggle: () => { if (!open.delete(s.id)) open.add(s.id); draw(); } }));
    }
    if (out.length === 0 && !failed) {
      const wait = !r || r.waiting > 0;
      out.push(h('div', { class: 'nw-none', data: { state: wait ? 'wait' : 'none' } }, h('p', null, t(wait ? 'news.wait' : flow.symbol === CHART && askedOf(on) === null ? 'news.noChart' : 'news.none')), !wait && isFiltered(flow) && h('button', { type: 'button', class: 'nw-pill', on: { click: () => commands.run('news.clear', { on }) } }, icon('x'), t('news.clear'))));
    }
    fill(list, out);
    if (focused) list.querySelector<HTMLElement>(`[data-id="${CSS.escape(focused)}"] .nw-title`)?.focus({ preventScroll: true });
    scroll.scrollTop = top;
    const below: Array<HTMLElement | null | false> = [
      r && r.total > r.stories.length && limit < MOST && h('button', { type: 'button', class: 'btn sm', data: { act: 'older' }, on: { click: older } }, t('news.older')),
      r && r.stories.length > 0 && h('p', { class: 'muted' }, [words(r), Array.from(new Set(r.stories.map((s) => s.source))).join(', '), r.waiting > 0 && t('news.more')].filter(Boolean).join(' · ')),
    ];
    foot.replaceChildren(...below.filter((x): x is HTMLElement => Boolean(x)));
  };

  /** Puts the held answer on the screen. */
  const take = (up: boolean): void => {
    if (held) got = held;
    held = null;
    arrived.hidden = true;
    if (up) scroll.scrollTop = 0;
    draw();
  };

  const isFresh = (id: string): boolean => (came.get(id) ?? 0) > performance.now() - FRESH && came.get(id) !== 0;
  /** `whole`: it was asked for by the reader, so nothing of it is held back or marked. */
  const answered = (r: StoriesReply, whole: boolean): void => {
    failed = '';
    // While sources are asked for the first time everything is new.
    const now = complete && !whole ? performance.now() : 0;
    came = new Map(r.stories.map((s) => [s.id, came.get(s.id) ?? now]));
    if (r.waiting === 0) complete = true;
    const there = new Set(got?.stories.map((s) => s.id));
    const top = got?.stories[0]?.time;
    const n = top === undefined || whole ? 0 : r.stories.filter((s) => !there.has(s.id) && s.time >= top).length;
    if (n > 0 && scroll.scrollTop > 60) {
      held = r;
      arrived.hidden = false;
      setText(arrived, t(n === 1 ? 'news.new.one' : 'news.new', { n }));
      return;
    }
    got = r;
    held = null;
    arrived.hidden = true;
    draw();
  };

  const load = async (whole = false): Promise<void> => {
    const flow = askedOf(on);
    turn?.abort();
    if (!flow) {
      got = { stories: [], total: 0, papers: [], asOf: 0, waiting: 0 };
      return draw();
    }
    const mine = (turn = new AbortController());
    const key = JSON.stringify(flow);
    const anew = key !== asked;
    if (anew) {
      asked = key;
      got = held = null;
      arrived.hidden = true;
      open.clear();
      came = new Map();
      complete = false;
      scroll.scrollTop = 0;
      draw();
    }
    try {
      const r = await getStories(flow, limit, mine.signal);
      if (turn !== mine) return;
      answered(r, anew || whole);
      again.in(r.waiting > 0 ? SOON : LATER);
    } catch (err) {
      if (turn !== mine || (err as Error).name === 'AbortError') return;
      failed = (err as Error).message;
      draw();
      again.in(LATER / 2);
    }
  };
  const visible = (): boolean => el.offsetParent !== null || !el.isConnected;
  const again = new Again(() => (visible() ? void load() : again.in(SOON)));
  const older = (): void => {
    limit = Math.min(MOST, limit + PAGE);
    if (held) take(false);
    void load(true);
  };
  const changed = (): void => {
    limit = PAGE;
    drawBar();
    void load();
  };
  const follow = (): void => {
    if (news.get(on).flow.symbol !== CHART) return;
    window.clearTimeout(rest);
    rest = window.setTimeout(() => {
      if (JSON.stringify(askedOf(on)) !== asked) changed();
    }, REST);
  };

  scroll.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    const all = Array.from(list.querySelectorAll<HTMLElement>('.nw-title'));
    const next = all[all.indexOf(document.activeElement as HTMLElement) + (ev.key === 'ArrowDown' ? 1 : -1)];
    if (!next) return;
    ev.preventDefault();
    next.focus();
  });
  shownNews.set(on, { refresh: () => void load(), copyAll: () => linesOf(got?.stories ?? []) });
  off.add(
    news.on(on, changed),
    onChartZone(() => got && draw()),
    calendarView.on(() => got && draw()),
    flows.events.on('changed', drawBar),
    alerts.events.on('changed', drawBar),
    workspace.events.on('active', follow),
    store.subscribe((s) => s.watchlists, () => { drawBar(); if (news.get(on).flow.watchlist) again.in(500); }),
    () => lengths.set(`[${JSON.stringify(on)},${asked}]`, limit),
    () => shownNews.delete(on),
    () => window.clearTimeout(rest),
    () => turn?.abort(),
    () => again.destroy(),
  );
  drawBar();
  void load();
  return { el, refresh: () => void load(), destroy: () => off.dispose() };
}
